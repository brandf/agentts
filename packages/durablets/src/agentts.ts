// agentts — the run-side TypeScript module for DurableTS (BRA-46).
//
// A run imports this module; the module wraps the core's trap(type, arg)
// builtin. This module is PORTABLE: it knows nothing about Muse, about
// any host, or about how a trap is executed. Execution lives below the
// plugin, behind the environment adapter (see plugin/adapter.ts) —
// swapping the adapter never touches this module, the core, the plugin,
// the scheduler, or any workflow.
//
//   import { job, exec, gate, sleep, cron, decide } from "agentts";
//   interface ScoreInput { value: number; }
//   interface ScoreResult { score: number; label: string; }
//   const r = job<ScoreInput, ScoreResult>({ spec: "score", input: { value: 7 } });
//
// TypeScript types are the ONLY source of truth (Brandon, 19:36 PST —
// this supersedes the earlier schema-first direction). There are no
// schemas anywhere in author code: no schema parameters, no schema
// builders, no validation in this module. The wrappers are generic-typed
// so the host can EXTRACT the contract from the types: on first run (or
// when the workflow source hash changes) the host (layer 2) runs a type
// extractor over the workflow source and produces JSON Schema per trap
// call, cached keyed by the workflow content hash and pinned with the
// frozen copy. The plugin then validates each trap result against the
// cached schema before resuming, throwing at the call site on failure.
//
// Extractor contract — what this module guarantees the host can rely on:
//   - Every wrapper is a generic function whose type parameters appear
//     directly on the exported function and resolve at the call site:
//     job<Input, Output>, decide<Output>. Call sites MUST supply
//     concrete, named types for both of job's type arguments (and for
//     decide's); a call with no type arguments, or with an unresolved
//     generic type parameter, has nothing to extract, and the host
//     FAILS LOUDLY at first run rather than silently skipping
//     validation. The M2 checker enforces concreteness.
//   - The trap arg is exactly the spec object the author passed, verbatim
//     — no added fields, no wrapping — so the journal's trap event arg
//     is the spec and the extractor's call-site mapping stays trivial.
//     The ONE exception is the call-site transport field (BRA-73):
//     each wrapper attaches `__agenttsSite` ({file, line, column} of
//     the call site in the bundle, captured from Error.stack) to the
//     arg it passes to trap() — the only channel from inside the
//     engine to the host, since the C core emits the trap event from
//     the arg alone and the core is not touched. The host strips that
//     key before dispatch (no adapter, repair handler, or schema
//     lookup ever sees it) and journals it as the trap event's
//     top-level `site`, so the journaled arg stays exactly the spec
//     the author passed. Authors must not use `__agenttsSite` as a
//     spec key — the host strips it from any arg that carries it.
//   - Only JSON-like data types are extractable (objects, arrays,
//     strings, numbers, booleans, unions, enums, optionals). A type
//     outside that subset (Date, Map, functions, recursive types the
//     extractor cannot express) fails loudly at first run.
//   - The fixed-result wrappers (exec, gate, sleep, cron) carry no type
//     arguments: their result type is fixed by the trap type itself, so
//     the host uses the exported result interface (ExecResult, ...).
//
// The combinators (all / any / race) are core builtins, re-exported
// here for convenience. trap itself stays the low-level core global.
// matrix (fanout over axis combinations, fail-fast/max-parallel),
// fanout (dynamic Send: runtime items -> parallel branches /
// child runs, partial-failure policy) and decisionCascade
// (BRA-47) are workflow-side helpers built on the
// combinators/wrappers — see their sections below.
//
// Trap-boundary JSON rule (Brandon, 19:39 PST). Everything crossing a
// trap boundary must be clean JSON data. Every wrapper below runs the
// arg through toJsonValue() before calling trap(): the check runs FIRST
// (can this even cross?), then the schema validation the host does
// against the extracted type. toJsonValue() throws synchronously at the
// call site — the trap never dispatches — with a precise error (path,
// what the value was, what to do). The core separately enforces arg-in
// at trap() entry in C for direct trap() callers (BRA-43 follow-up);
// the plugin enforces result-out before resume plus every journal
// write (BRA-45). This generalizes the all-combinator lesson (a thunk
// returning undefined lost its value key through the JSON round-trip):
// the same class of bug, now a boundary rule instead of a footgun.
// Plain JSON.stringify is NOT the mechanism — it fails silently (drops
// functions/undefined/symbols from objects, turns Map/Set into {},
// NaN/Infinity into null, class instances into plain objects with
// methods dropped).

declare function trap(type: string, arg: unknown): unknown;

// ------------------------------------------- call-site capture (BRA-73)
/**
 * Reserved trap-arg key carrying a wrapper-captured call site (see
 * the extractor-contract note above). Exported so the host can strip
 * it — it is transport, not part of any spec.
 */
export const TRAP_SITE_KEY = "__agenttsSite";

/** A call site: bundle coordinates (see below). */
export interface TrapSite {
  file: string;
  line: number;
  column: number;
}

/**
 * The seven wrapper names, plus this helper and the boundary check:
 * frames for these are the trap machinery, not the call site.
 * decisionCascade is here too: its internal wrapper calls report
 * the workflow's decisionCascade() call site, not the module
 * interior — the four tiers share that one call site, and the
 * journal tells them apart by trapId/type.
 *
 * `run` is ambiguous (BRA-105): it is both a wrapper and the
 * conventional entry-function name, so a workflow's call-site
 * frame is itself named `run`. captureTrapSite therefore treats a
 * `run` frame as a wrapper frame ONLY when it directly called
 * captureTrapSite (the first frame after it) — any later `run`
 * frame is the workflow's entry, i.e. the call site. The old
 * blanket skip walked past the call site to the driver's `run()`
 * line for every trap in every conventionally-named workflow.
 * The other names are safe to skip blanket-wise: a workflow helper
 * sharing one (e.g. a local `job`) is skipped one frame too far,
 * and the site reported is then its caller, still a real call site
 * in the workflow.
 */
const TRAP_FRAME_NAMES = new Set([
  "job",
  "exec",
  "gate",
  "sleep",
  "cron",
  "decide",
  "run",
  "decisionCascade",
  "putArtifact",
  "getArtifact",
  "saga",
  "fanout",
  "toolCall",
  "handoff",
  "evalHarness",
  "pinVersions",
  "structuredOutput",
  "compactContext",
  "retrieveContext",
  "sandboxExec",
  "modelCall",
  "guardrail",
  "groundedAnswer",
  "approvalEscalation",
  "traceSpan",
  "feedback",
  "agentPlan",
  "retryPolicy",
  "circuitBreaker",
  "fallbackChain",
  "consensusVote",
  "reflection",
  "fileWatch",
  "dependencyWait",
  "lineage",
  "lease",
  "barrier",
  "priorityQueue",
  "sampling",
  "diff",
  "assertion",
  "routing",
  "deduplication",
  "batching",
  "aggregation",
  "ranking",
  "joinPairs",
  "windowCounter",
  "semaphore",
  "cache",
  "paginate",
  "debounce",
  "fencing",
  "outbox",
  "featureFlag",
  "schemaMigration",
  "quota",
  "snapshotDiff",
  "vectorClock",
  "leaderElection",
  "merkleProof",
  "blackboard",
  "driftDetection",
  "bloomFilter",
  "hyperLogLog",
  "escrow",
  "auction",
  "invite",
  "streak",
  "calibration",
  "countMinSketch",
  "reservoir",
  "gossip",
  "antiEntropy",
  "twoPhaseCommit",
  "logReplication",
  "crdtCounter",
  "bulkhead",
  "tokenBucket",
  "consistentHash",
  "quorumRead",
  "shardMap",
  "minHash",
  "tDigest",
  "ucbBandit",
  "beamSearch",
  "unionFind",
  "invertedIndex",
  "watermark",
  "mvcc",
  "orSet",
  "capabilityAttenuation",
  "hashChainAudit",
  "policyDecision",
  "edfScheduler",
  "weightedFairQueue",
  "aStarPlanner",
  "topologicalPlan",
  "knapsack",
  "stableMatching",
  "ahoCorasick",
  "trie",
  "viterbi",
  "pageRank",
  "singleflight",
  "editDistance",
  "intervalScheduling",
  "huffman",
  "kruskal",
  "kMeans",
  "naiveBayes",
  "kalmanFilter",
  "dijkstra",
  "fenwickTree",
  "kmp",
  "lcs",
  "convexHull",
  "matrixChain",
  "bipartiteMatching",
  "bellmanFord",
  "segmentTree",
  "rabinKarp",
  "suffixArray",
  "tarjanScc",
  "maxFlow",
  "assignment",
  "floydWarshall",
  "welford",
  "linearRegression",
  "decisionTree",
  "minCostFlow",
  "longestIncreasingSubsequence",
  "closestPair",
  "travelingSalesman",
  "kNearestNeighbors",
  "dbscan",
  "exponentialSmoothing",
  "markovChain",
  "gradientDescent",
  "graphColoring",
  "perceptron",
  "logisticRegression",
  "principalComponent",
  "dynamicTimeWarping",
  "monteCarlo",
  "simulatedAnnealing",
  "primMst",
  "randomForest",
  "supportVector",
  "adaboost",
  "hiddenMarkov",
  "qLearning",
  "thompsonSampling",
  "fourierTransform",
  "geneticAlgorithm",
  "alphaBetaSearch",
  "autocorrelation",
  "ridgeRegression",
  "setCover",
  "articulationPoints",
  "rocAuc",
  "crossValidation",
  "confusionMatrix",
  "boyerMooreMajority",
  "maxSubarray",
  "manacherPalindrome",
  "rangeMinimumQuery",
  "linearProgramming",
  "binaryHeap",
  "skipList",
  "treap",
  "binaryLiftingLca",
  "eulerianPath",
  "bridges",
  "chineseRemainder",
  "millerRabin",
  "extendedEuclid",
  "modularInverse",
  "sieve",
  "zAlgorithm",
  "avlTree",
  "cuckooHashing",
  "shamirSecretSharing",
  "hammingCode",
  "crc32",
  "burrowsWheeler",
  "aliasMethod",
  "spaceSaving",
  "rendezvousHashing",
  "reedSolomon",
  "arithmeticCoding",
  "bTree",
  "redBlackTree",
  "pairingHeap",
  "suffixAutomaton",
  "waveletTree",
  "fibonacciHeap",
  "splayTree",
  "kdTree",
  "bytePairEncoding",
  "fmIndex",
  "geohash",
  "lamportClock",
  "intervalTree",
  "radixTree",
  "cartesianTree",
  "binomialHeap",
  "quotientFilter",
  "rope",
  "deltaEncoding",
  "runLengthEncoding",
  "lzwCompression",
  "bPlusTree",
  "ternarySearchTree",
  "robinHoodHashing",
  "linearProbing",
  "persistentArray",
  "countingBloomFilter",
  "hilbertCurve",
  "quadTree",
  "pieceTable",
  "eliasFanoEncoding",
  "frontCoding",
  "jumpConsistentHash",
  "simhash",
  "bm25",
  "misraGries",
  "countSketch",
  "multiplicativeWeights",
  "successiveHalving",
  "gumbelTopk",
  "epsilonGreedy",
  "nucleusSampling",
  "attention",
  "particleFilter",
  "pidController",
  "xorFilter",
  "smithWaterman",
  "tfIdf",
  "cosineSimilarity",
  "gaussianElimination",
  "needlemanWunsch",
  "hierarchicalClustering",
  "apriori",
  "isolationForest",
  "powerIteration",
  "conjugateGradient",
  "choleskyDecomposition",
  "karatsubaMultiplication",
  "strassenMultiplication",
  "gaussSeidel",
  "lassoRegression",
  "qrDecomposition",
  "gradientBoosting",
  "adamOptimizer",
  "mutualInformation",
  "pollardRho",
  "delaunayTriangulation",
  "babyStepGiantStep",
  "dpllSatSolver",
  "newtonRaphson",
  "shapleyValue",
  "criticalPathMethod",
  "binPacking",
  "conformalPrediction",
  "reciprocalRankFusion",
  "isotonicRegression",
  "nashEquilibrium",
  "kaplanMeier",
  "cubicSpline",
  "haltonSequence",
  "differentialEvolution",
  "cusumChangepoint",
  "cohensKappa",
  "benjaminiHochberg",
  "betweennessCentrality",
  "gaussianMixture",
  "kendallTau",
  "localOutlierFactor",
  "tabuSearch",
  "spearmanCorrelation",
  "wilcoxonSignedRank",
  "chiSquaredTest",
  "particleSwarm",
  "nelderMead",
  "spectralClustering",
  "meanShift",
  "affinityPropagation",
  "gaussianProcess",
  "birchClustering",
  "hdbscan",
  "localLinearEmbedding",
  "kMedoids",
  "fuzzyCMeans",
  "opticsClustering",
  "kernelPca",
  "nonNegativeMatrixFactorization",
  "latentDirichletAllocation",
  "isomap",
  "diffusionMap",
  "truncatedSvd",
  "tSne",
  "umap",
  "selfOrganizingMap",
  "independentComponentAnalysis",
  "linearDiscriminantAnalysis",
  "elasticNet",
  "coxProportionalHazards",
  "metropolisHastings",
  "multidimensionalScaling",
  "quantileRegression",
  "monteCarloTreeSearch",
  "bayesianOptimization",
  "kolmogorovSmirnov",
  "word2vec",
  "fisherExact",
  "oneWayAnova",
  "quadraticDiscriminantAnalysis",
  "matrixCompletion",
  "labelPropagation",
  "cmaEs",
  "smote",
  "studentTTest",
  "kruskalWallis",
  "friedmanTest",
  "mcnemarTest",
  "cochranQ",
  "signTest",
  "runsTest",
  "kernelRidge",
  "ransac",
  "theilSen",
  "observe",
  "delegate",
  "checkpoint",
  "budgetAlert",
  "memoryRecall",
  "retrieve",
  "patched",
  "getVersion",
  "deprecatePatch",
  "continueAsNew",
  "upsertSearchAttributes",
  "storePut",
  "storeGet",
  "storeDelete",
  "storeList",
  "storeSearch",
  "bindRunState",
  "refreshBoundLocals",
  "trapAndRefreshBoundLocals",
  "captureTrapSite",
  "toJsonValue",
]);

/**
 * Capture the caller's call site from Error.stack, skipping wrapper
 * frames. The coordinates refer to the BUNDLE (the workflow is
 * bundled before the C host evals it — verified live on the engine:
 * `at f (/tmp/.../bundle-<run>.js:134:19)`), so they are only
 * interpretable against the bundle + source map the host pins with
 * the run (BRA-73: `bundlePath`/`bundleMapPath` on the
 * lifecycle-started event). Never throws: an unparseable stack (a
 * future engine format, a missing stack) yields null and the
 * wrapper sends the arg without a site — the trap still dispatches.
 */
export function captureTrapSite(): TrapSite | null {
  try {
    const stack = new Error().stack;
    if (typeof stack !== "string") return null;
    // The first "at" frame is this function itself (the Error was
    // created here); the frame after it is the wrapper that called
    // us. `firstAfterCapture` tracks exactly that frame: a `run`
    // frame is a wrapper frame only there (see TRAP_FRAME_NAMES).
    let firstAfterCapture = true;
    for (const raw of stack.split("\n")) {
      const line = raw.trim();
      if (!line.startsWith("at ")) continue;
      // QuickJS (the engine) and V8/Bun agree on the two shapes:
      //   at name (file:line:column)   /   at file:line:column
      const m = line.match(/^at (?:(.+?) \((.+):(\d+):(\d+)\)|(.+):(\d+):(\d+))$/);
      if (!m) continue;
      const name = m[1] ?? "";
      const file = m[2] ?? m[5] ?? "";
      const lineNo = Number(m[3] ?? m[6]);
      const colNo = Number(m[4] ?? m[7]);
      if (!file || !Number.isFinite(lineNo) || !Number.isFinite(colNo)) continue;
      if (name === "captureTrapSite") {
        firstAfterCapture = true;
        continue;
      }
      // A later `run` frame is the workflow's entry — the call site
      // itself — not a wrapper frame. Return it.
      if (name === "run" && !firstAfterCapture) {
        return { file, line: lineNo, column: colNo };
      }
      firstAfterCapture = false;
      if (TRAP_FRAME_NAMES.has(name)) continue;
      return { file, line: lineNo, column: colNo };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Attach a captured site to a JSON-clean arg copy for the trap call.
 * The site rides inside the arg (the C core serializes the arg into
 * the trap event — the only channel out of the engine); the host
 * strips it before dispatch and journals it as the event's `site`.
 */
function withTrapSite(cleanArg: unknown, site: TrapSite | null): unknown {
  if (!site) return cleanArg;
  if (cleanArg !== null && typeof cleanArg === "object" && !Array.isArray(cleanArg)) {
    return { ...(cleanArg as Record<string, unknown>), [TRAP_SITE_KEY]: site };
  }
  return cleanArg;
}

// ------------------------------------------- bound snapshot locals
// bindRunState() (run-lifecycle section below) registers the
// object it returns here. The registry and the bound objects
// live in the snapshot heap, so they survive suspension
// exactly like any other local. Every wrapper trap
// (job/exec/gate/sleep/cron/decide/run/artifact, fanout child
// runs) refreshes the bound objects in place after it settles
// — value or throw — by re-reading the journal-derived state
// document over one lifecycle getRunState trap. That is what
// lets a held-state edit (`agentts state edit`, journaled
// state-edited before/after) reach locals the workflow
// already holds: the run parks held at a trap, the edit lands
// in the journal, and on resume the wrapper refreshes the
// bound object before the workflow's next line reads it — no
// getRunState() re-read needed. Workflows that never bind pay
// nothing: an empty registry refreshes as a no-op and inserts
// no trap. The precise residual: plain copies
// (`let plan = state.plan`, destructured primitives) are
// snapshot values with no name-to-slot map in the snapshot
// format, so no edit reaches those — bind the object, read
// properties off it. Direct trap() calls and the all/any/race
// join do not refresh by themselves; the next wrapper trap
// does (inside a combinator branch, that branch's copy
// refreshes on its own wrapper traps).
const boundLocalsRegistry: Record<string, unknown>[] = [];
let boundLocalsRefreshing = false;

/** Mirror `state` into every bound locals object IN PLACE:
 * object identity is the binding, so keys are deleted/set on
 * the same object the workflow holds. Values are deep-copied
 * per object (state is JSON-clean by construction) so two
 * bound views never alias one nested object. Local mutations
 * of a bound object are NOT published — the journal document
 * wins at the next refresh; publish with setRunState() /
 * bindRunState(). */
function applyBoundLocals(state: Record<string, unknown>): void {
  for (const locals of boundLocalsRegistry) {
    for (const key of Object.keys(locals)) {
      if (!(key in state)) delete locals[key];
    }
    for (const [key, value] of Object.entries(state)) {
      locals[key] =
        value !== null && typeof value === "object"
          ? JSON.parse(JSON.stringify(value))
          : value;
    }
  }
}

/** Re-read the state document and mirror it into the bound
 * locals. One host-owned lifecycle trap; the host reads the
 * document fresh from the journal, so an edit journaled by
 * another process while this run was held is what lands. */
function refreshBoundLocals(): void {
  if (!boundLocalsRegistry.length || boundLocalsRefreshing) return;
  boundLocalsRefreshing = true;
  try {
    const result = trap(
      "lifecycle",
      withTrapSite({ op: "getRunState" }, captureTrapSite()),
    ) as { state?: Record<string, unknown> } | null;
    applyBoundLocals(result?.state ?? {});
  } finally {
    boundLocalsRefreshing = false;
  }
}

/** Every wrapper trap goes through here so a resume — gate
 * answer, signal, cost-park/heartbeat-park re-dispatch, sleep
 * wake — refreshes bound snapshot locals before workflow code
 * reads them again. On a throw the refresh still runs (a
 * compensation reading locals after a held edit sees the
 * edit); a refresh failure on that path never masks the
 * original throw. On the value path a refresh failure (e.g.
 * cancellation delivered at the refresh trap) propagates
 * named like any trap throw. */
function trapAndRefreshBoundLocals(type: string, arg: unknown): unknown {
  let result: unknown;
  try {
    result = trap(type, arg);
  } catch (e) {
    try {
      refreshBoundLocals();
    } catch {
      /* the original throw is the one that matters */
    }
    throw e;
  }
  refreshBoundLocals();
  return result;
}

/**
 * The core combinator builtins, re-exported. These are the globals
 * themselves — read off globalThis at import time, so the exported value
 * IS the builtin (same function object, no wrapper frame: calling one
 * suspends exactly as calling the global does). A bare `export { all }`
 * over an ambient declaration cannot work: the declaration is type-only
 * and the bundler has no runtime binding to export, so the first
 * workflow that imported a combinator failed the build. `trap` needs no
 * such alias: it is only ever called, never exported, so the bare
 * identifier resolves to the global at call time.
 */
export interface AllFn {
  <T>(thunks: (() => T)[], failFast: true): T[];
  <T>(thunks: (() => T)[], failFast?: false): Outcome<T>[];
  <T>(thunks: (() => T)[], failFast: boolean): Outcome<T>[] | T[];
}
export interface AnyFn {
  <T>(thunks: (() => T)[]): T;
}
export interface RaceFn {
  <T>(thunks: (() => T)[]): T;
}

export const all: AllFn = (globalThis as unknown as { all: AllFn }).all;
export const any: AnyFn = (globalThis as unknown as { any: AnyFn }).any;
export const race: RaceFn = (globalThis as unknown as { race: RaceFn }).race;

/** The trap types, by the string the core routes on. */
export type TrapType = "job" | "exec" | "gate" | "sleep" | "cron" | "decide" | "run" | "artifact" | "saga" | "lifecycle" | "fanout" | "toolCall" | "handoff" | "evalHarness" | "pinVersions" | "structuredOutput" | "compactContext" | "retrieveContext" | "sandboxExec" | "modelCall" | "guardrail" | "groundedAnswer" | "approvalEscalation" | "traceSpan" | "feedback" | "agentPlan" | "retrieve" | "memoryRecall" | "budgetAlert" | "checkpoint" | "delegate" | "observe" | "retryPolicy" | "circuitBreaker" | "fallbackChain" | "consensusVote" | "reflection" | "fileWatch" | "dependencyWait" | "lineage" | "lease" | "barrier" | "priorityQueue" | "sampling" | "diff" | "assertion" | "routing" | "deduplication" | "batching" | "aggregation" | "ranking" | "joinPairs" | "windowCounter" | "semaphore" | "cache" | "paginate" | "debounce" | "fencing" | "outbox" | "featureFlag" | "schemaMigration" | "quota" | "snapshotDiff" | "vectorClock" | "leaderElection" | "merkleProof" | "blackboard" | "driftDetection" | "bloomFilter" | "hyperLogLog" | "escrow" | "auction" | "invite" | "streak" | "calibration" | "countMinSketch" | "reservoir" | "gossip" | "antiEntropy" | "twoPhaseCommit" | "logReplication" | "crdtCounter" | "bulkhead" | "tokenBucket" | "consistentHash" | "quorumRead" | "shardMap" | "minHash" | "tDigest" | "ucbBandit" | "beamSearch" | "unionFind" | "invertedIndex" | "watermark" | "mvcc" | "orSet" | "capabilityAttenuation" | "hashChainAudit" | "policyDecision" | "edfScheduler" | "weightedFairQueue" | "aStarPlanner" | "topologicalPlan" | "knapsack" | "stableMatching" | "ahoCorasick" | "trie" | "viterbi" | "pageRank" | "singleflight" | "editDistance" | "intervalScheduling" | "huffman" | "kruskal" | "kMeans" | "naiveBayes" | "kalmanFilter" | "dijkstra" | "fenwickTree" | "kmp" | "lcs" | "convexHull" | "matrixChain" | "bipartiteMatching" | "bellmanFord" | "segmentTree" | "rabinKarp" | "suffixArray" | "tarjanScc" | "maxFlow" | "assignment" | "floydWarshall" | "welford" | "linearRegression" | "decisionTree" | "minCostFlow" | "longestIncreasingSubsequence" | "closestPair" | "travelingSalesman" | "kNearestNeighbors" | "dbscan" | "exponentialSmoothing" | "markovChain" | "gradientDescent" | "graphColoring" | "perceptron" | "logisticRegression" | "principalComponent" | "dynamicTimeWarping" | "monteCarlo" | "simulatedAnnealing" | "primMst" | "randomForest" | "supportVector" | "adaboost" | "hiddenMarkov" | "qLearning" | "thompsonSampling" | "fourierTransform" | "geneticAlgorithm" | "alphaBetaSearch" | "autocorrelation" | "ridgeRegression" | "setCover" | "articulationPoints" | "rocAuc" | "crossValidation" | "confusionMatrix" | "boyerMooreMajority" | "maxSubarray" | "manacherPalindrome" | "rangeMinimumQuery" | "linearProgramming" | "binaryHeap" | "skipList" | "treap" | "binaryLiftingLca" | "eulerianPath" | "bridges" | "chineseRemainder" | "millerRabin" | "extendedEuclid" | "modularInverse" | "sieve" | "zAlgorithm" | "avlTree" | "cuckooHashing" | "shamirSecretSharing" | "hammingCode" | "crc32" | "burrowsWheeler" | "aliasMethod" | "spaceSaving" | "rendezvousHashing" | "reedSolomon" | "arithmeticCoding" | "bTree" | "redBlackTree" | "pairingHeap" | "suffixAutomaton" | "waveletTree" | "fibonacciHeap" | "splayTree" | "kdTree" | "bytePairEncoding" | "fmIndex" | "geohash" | "lamportClock" | "intervalTree" | "radixTree" | "cartesianTree" | "binomialHeap" | "quotientFilter" | "rope" | "deltaEncoding" | "runLengthEncoding" | "lzwCompression" | "bPlusTree" | "ternarySearchTree" | "robinHoodHashing" | "linearProbing" | "persistentArray" | "countingBloomFilter" | "hilbertCurve" | "quadTree" | "pieceTable" | "eliasFanoEncoding" | "frontCoding" | "jumpConsistentHash" | "simhash" | "bm25" | "misraGries" | "countSketch" | "multiplicativeWeights" | "successiveHalving" | "gumbelTopk" | "epsilonGreedy" | "nucleusSampling" | "attention" | "particleFilter" | "pidController" | "xorFilter" | "smithWaterman" | "tfIdf" | "cosineSimilarity" | "gaussianElimination" | "needlemanWunsch" | "hierarchicalClustering" | "apriori" | "isolationForest" | "powerIteration" | "conjugateGradient" | "choleskyDecomposition" | "karatsubaMultiplication" | "strassenMultiplication" | "gaussSeidel" | "lassoRegression" | "qrDecomposition" | "gradientBoosting" | "adamOptimizer" | "mutualInformation" | "pollardRho" | "delaunayTriangulation" | "babyStepGiantStep" | "dpllSatSolver" | "newtonRaphson" | "shapleyValue" | "criticalPathMethod" | "binPacking" | "conformalPrediction" | "reciprocalRankFusion" | "isotonicRegression" | "nashEquilibrium" | "kaplanMeier" | "cubicSpline" | "haltonSequence" | "differentialEvolution" | "cusumChangepoint" | "cohensKappa" | "benjaminiHochberg" | "betweennessCentrality" | "gaussianMixture" | "kendallTau" | "localOutlierFactor" | "tabuSearch" | "spearmanCorrelation" | "wilcoxonSignedRank" | "chiSquaredTest" | "particleSwarm" | "nelderMead" | "spectralClustering" | "meanShift" | "affinityPropagation" | "gaussianProcess" | "birchClustering" | "hdbscan" | "localLinearEmbedding" | "kMedoids" | "fuzzyCMeans" | "opticsClustering" | "kernelPca" | "nonNegativeMatrixFactorization" | "latentDirichletAllocation" | "isomap" | "diffusionMap" | "truncatedSvd" | "tSne" | "umap" | "selfOrganizingMap" | "independentComponentAnalysis" | "linearDiscriminantAnalysis" | "elasticNet" | "coxProportionalHazards" | "metropolisHastings" | "multidimensionalScaling" | "quantileRegression" | "monteCarloTreeSearch" | "bayesianOptimization" | "kolmogorovSmirnov" | "word2vec" | "fisherExact" | "oneWayAnova" | "quadraticDiscriminantAnalysis" | "matrixCompletion" | "labelPropagation" | "cmaEs" | "smote" | "studentTTest" | "kruskalWallis" | "friedmanTest" | "mcnemarTest" | "cochranQ" | "signTest" | "runsTest" | "kernelRidge" | "ransac" | "theilSen";

/**
 * Per-trap timeouts (agent heartbeat + timeout taxonomy): named
 * bounds on one dispatched trap attempt, declared in the spec of
 * a job/exec/decide trap. All optional; at least one when present.
 *
 *  - `scheduleToStartMs`: queued -> dispatch-start bound. The
 *    trap sat queued (suspended awaiting dispatch, or re-queued
 *    by a heartbeat-park resume) longer than this before an
 *    attempt started: settles as a catchable TrapTimeout
 *    throw at the call site whose message names the kind
 *    (the journal/query carry it structured); the work
 *    never starts.
 *  - `startToCloseMs`: dispatch-start -> settle bound. An
 *    attempt that runs longer settles as a catchable TrapTimeout
 *    throw naming start-to-close; the late answer is discarded.
 *    Process-spawning adapters kill the child at the bound.
 *  - `heartbeatMs`: max gap between heartbeat signals while the
 *    attempt runs. Signals are the trap's progress events
 *    (`stream: true` output lines / `agentts-progress:` worker
 *    lines); dispatch start and settle bound the first/last gap,
 *    so a trap that emits nothing heartbeats only by settling
 *    inside the bound. A miss does not fail the run: it PARKS
 *    held at the trap, named (parked inbox kind
 *    "heartbeat-timeout"), answer discarded, until
 *    `agentts inbox resume <runId>` re-queues it and the next
 *    drive re-dispatches the trap as a fresh attempt.
 *
 * Bounds must be finite positive ms (at most 366d); an unknown
 * option, an empty object, or a bad bound throws synchronously
 * here (TrapTimeoutRefusal) and the host refuses the same shapes
 * named for a direct trap() call — nothing dispatched either way.
 */
export interface TrapTimeouts {
  scheduleToStartMs?: number;
  startToCloseMs?: number;
  heartbeatMs?: number;
}

/** The named timeout taxonomy a TrapTimeout throw carries. */
export type TrapTimeoutKind = "schedule-to-start" | "start-to-close" | "heartbeat";

/** Synchronous spec check shared by job/exec/decide (the host
 * re-checks at dispatch for direct trap() calls — same rules,
 * same refusal name; see src/trap-timeouts.ts). */
function checkTrapTimeouts(type: string, timeouts: TrapTimeouts | undefined): void {
  if (timeouts === undefined) return;
  const refuse = (detail: string): never => {
    throw new Error(
      `TrapTimeoutRefusal: ${type} ${detail} — timeouts must be { scheduleToStartMs?, startToCloseMs?, heartbeatMs? } ` +
        `with finite positive ms bounds (at most ${366 * 24 * 60 * 60 * 1000}ms / 366d); nothing dispatched`,
    );
  };
  if (!timeouts || typeof timeouts !== "object" || Array.isArray(timeouts)) {
    refuse(`carries timeouts ${JSON.stringify(timeouts) ?? String(timeouts)}, which is not an object`);
  }
  const keys = Object.keys(timeouts);
  for (const k of keys) {
    if (k !== "scheduleToStartMs" && k !== "startToCloseMs" && k !== "heartbeatMs") {
      refuse(`carries unknown timeout option "${k}" (known: scheduleToStartMs, startToCloseMs, heartbeatMs)`);
    }
  }
  if (keys.length === 0) {
    refuse(`carries an empty timeouts {} — declare at least one bound or omit timeouts`);
  }
  for (const k of ["scheduleToStartMs", "startToCloseMs", "heartbeatMs"] as const) {
    const v = timeouts[k];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 366 * 24 * 60 * 60 * 1000) {
      refuse(`carries timeouts.${k} ${JSON.stringify(v) ?? String(v)}, which is not a finite positive ms bound`);
    }
  }
}

/**
 * Any clean JSON value — the type of "arbitrary data that may cross a
 * trap boundary". Recursive by design: an object maps string keys to
 * JsonValues, an array holds JsonValues. The runtime boundary check
 * (toJsonValue) is what enforces this shape; the type is the static
 * statement of it, and the host's extractor can express it as a
 * recursive JSON Schema (JsonValue / JsonObject in $defs).
 */
export interface JsonObject {
  [key: string]: JsonValue;
}
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | JsonObject;

/**
 * One branch outcome from collect-all `all()`: a value, or the error.
 * The error is a JsonValue, not `unknown`: whatever was thrown crossed
 * the branch boundary as clean JSON (an Error arrives as its
 * { name, message } record; a thrown non-Error crosses as-is), so the
 * honest type is "any JSON value" — and unlike `unknown`, that type is
 * extractable by the host into a real schema.
 */
export type Outcome<T> = { ok: true; value: T } | { ok: false; error: JsonValue };

// ------------------------------------------------------- JSON boundary rule
/**
 * Thrown by toJsonValue() when a value cannot cross a trap boundary.
 * `path` is the JSON path to the offending value (`$` is the root,
 * `$.input.deadline`, `$.items[2]`); `kind` is a machine-readable token
 * for retry feedback (undefined, function, symbol, bigint,
 * non-finite-number, invalid-date, map, set, typed-array, array-buffer,
 * class-instance, circular, non-string-key, array-hole, array-extra-key,
 * max-depth, unreadable). The message carries the path, what the value
 * was, and what to do.
 */
export class JsonBoundaryError extends Error {
  readonly path: string;
  readonly kind: string;
  constructor(what: string, path: string, kind: string, detail: string, fix: string) {
    super(`JSON boundary (${what}): ${path} ${detail}; ${fix}`);
    this.name = "JsonBoundaryError";
    this.path = path;
    this.kind = kind;
  }
}

/** Nesting cap: a precise error beats a stack-overflow crash. */
const MAX_JSON_DEPTH = 1000;

/**
 * Strict check-then-serialize for the trap boundary (Brandon, 19:39 PST).
 *
 * Walks `value` once, validating AND building a fresh clean copy:
 * the author's object is never mutated, and the copy is what crosses.
 *
 * ACCEPT: null, boolean, string, finite number, array, plain object
 * (Object.prototype or null prototype, string keys). Date is the ONE
 * sanctioned conversion, to its ISO string (the standard JSON
 * convention — Date.prototype.toJSON). The host's type extractor maps
 * Date to { type: "string", format: "date-time" } for the same reason.
 *
 * REJECT (each with path + what-it-was + what-to-do): undefined anywhere
 * (a trap must return a value or throw — use null, not undefined, for
 * no value), function, symbol, BigInt, NaN/Infinity, Map/Set, typed
 * arrays/DataView/ArrayBuffer, class instances (non-plain prototype),
 * circular references, non-string (symbol) keys, array holes, extra
 * keys on arrays, nesting past MAX_JSON_DEPTH, and unreadable properties.
 *
 * Notes: a value referenced twice without a cycle (a DAG) is fine — it
 * is copied at each occurrence, exactly as JSON.stringify duplicates it.
 * Only true cycles are rejected (ancestors, not all seen objects, are
 * tracked). A plain object carrying a `toJSON` function is rejected as
 * a function-valued property — no silent user-code invocation during
 * serialization. Proxies are not detected; the walk validates the values
 * it observes through them.
 *
 * Every wrapper below calls this on its arg before trap(). The plugin
 * reuses this same helper for result-out and journal writes (BRA-45),
 * so one implementation defines "clean JSON" everywhere.
 */
export function toJsonValue(value: unknown, what = "value"): unknown {
  const ancestors = new Map<object, string>();
  const fail = (path: string, kind: string, detail: string, fix: string): never => {
    throw new JsonBoundaryError(what, path, kind, detail, fix);
  };
  const read = (obj: object, key: string | number, path: string): unknown => {
    try {
      return (obj as Record<string | number, unknown>)[key];
    } catch (e) {
      return fail(
        path,
        "unreadable",
        `could not be read (${e instanceof Error ? e.message : String(e)})`,
        "make the property readable or drop it",
      );
    }
  };
  const clean = (v: unknown, path: string, depth: number): unknown => {
    if (depth > MAX_JSON_DEPTH) {
      return fail(path, "max-depth", `is nested past ${MAX_JSON_DEPTH} levels`, "flatten the value");
    }
    if (v === null) return null;
    switch (typeof v) {
      case "boolean":
      case "string":
        return v;
      case "number":
        if (!Number.isFinite(v)) {
          return fail(
            path,
            "non-finite-number",
            `is ${String(v)}`,
            "use a finite number or null — JSON has no NaN or Infinity",
          );
        }
        return v;
      case "undefined":
        return fail(
          path,
          "undefined",
          "is undefined",
          "a trap must return a value or throw — use null, not undefined, for no value",
        );
      case "function":
        return fail(path, "function", "is a function", "functions cannot cross a trap boundary — pass plain JSON data instead");
      case "symbol":
        return fail(path, "symbol", `is a symbol (${String(v)})`, "symbols cannot cross a trap boundary — pass plain JSON data instead");
      case "bigint":
        return fail(path, "bigint", `is a BigInt (${String(v)})`, "BigInts cannot cross a trap boundary — pass a string or number instead");
      case "object":
        break;
      default:
        return fail(path, "unknown", `has unhandled typeof ${typeof v}`, "pass plain JSON data instead");
    }
    // object from here on
    if (ancestors.has(v)) {
      return fail(
        path,
        "circular",
        `is a circular reference (already seen at ${ancestors.get(v)})`,
        "break the cycle — JSON cannot represent circular structures",
      );
    }
    if (v instanceof Date) {
      if (!Number.isFinite(v.getTime())) {
        return fail(path, "invalid-date", "is an invalid Date", "pass a valid Date or an ISO string");
      }
      return v.toISOString();
    }
    if (v instanceof Map) {
      return fail(path, "map", `is a Map with ${v.size} entries`, "convert it to a plain object or array first — JSON.stringify would silently turn it into {}");
    }
    if (v instanceof Set) {
      return fail(path, "set", `is a Set with ${v.size} entries`, "convert it to an array first — JSON.stringify would silently turn it into {}");
    }
    if (typeof ArrayBuffer !== "undefined" && v instanceof ArrayBuffer) {
      return fail(path, "array-buffer", "is an ArrayBuffer", "binary data cannot cross a trap boundary — encode it (e.g. base64) first");
    }
    if (ArrayBuffer.isView(v)) {
      const name = Object.prototype.toString.call(v).slice(8, -1);
      return fail(path, "typed-array", `is a ${name}`, "typed arrays cannot cross a trap boundary — convert to a plain array first");
    }
    if (Array.isArray(v)) {
      ancestors.set(v, path);
      try {
        const out: unknown[] = [];
        for (let i = 0; i < v.length; i++) {
          if (!(i in v)) {
            return fail(
              `${path}[${i}]`,
              "array-hole",
              "is a hole in an array",
              "fill the hole or use null — JSON.stringify would silently turn it into null",
            );
          }
          out.push(clean(read(v, i, `${path}[${i}]`), `${path}[${i}]`, depth + 1));
        }
        for (const k of Object.keys(v)) {
          if (!/^(0|[1-9]\d*)$/.test(k) || Number(k) >= v.length) {
            return fail(
              `${path}.${k}`,
              "array-extra-key",
              `is an extra property ${JSON.stringify(k)} on an array`,
              "move it to a plain object — JSON.stringify would silently drop it",
            );
          }
        }
        for (const s of Object.getOwnPropertySymbols(v)) {
          if (Object.propertyIsEnumerable.call(v, s)) {
            return fail(path, "non-string-key", `has a symbol key (${String(s)})`, "JSON keys must be strings — drop the symbol key");
          }
        }
        return out;
      } finally {
        ancestors.delete(v);
      }
    }
    const proto: unknown = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) {
      const ctor = (v as { constructor?: { name?: string } }).constructor?.name ?? "unknown";
      return fail(
        path,
        "class-instance",
        `is an instance of ${ctor}`,
        "only plain objects cross a trap boundary — convert it to a plain object first (JSON.stringify would silently drop its methods)",
      );
    }
    for (const s of Object.getOwnPropertySymbols(v)) {
      if (Object.propertyIsEnumerable.call(v, s)) {
        return fail(path, "non-string-key", `has a symbol key (${String(s)})`, "JSON keys must be strings — drop the symbol key");
      }
    }
    ancestors.set(v, path);
    try {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v)) {
        out[k] = clean(read(v, k, `${path}.${k}`), `${path}.${k}`, depth + 1);
      }
      return out;
    } finally {
      ancestors.delete(v);
    }
  };
  return clean(value, "$", 0);
}

// ------------------------------------------------------------------ matrix
/**
 * Matrix fanout (backlog slice 10): one definition x combinations,
 * with fail-fast / max-parallel policy — the GitHub Actions matrix
 * shape, adapted to the combinators this engine already has.
 *
 *   const outcomes = matrix(
 *     { variant: ["opus", "sonnet"], prompt: ["terse", "full"] },
 *     (cell) => job<JudgeInput, JudgeVerdict>({
 *       spec: "judge",
 *       input: { variant: cell.variant, prompt: cell.prompt },
 *     }),
 *     { maxParallel: 2 },
 *   );
 *
 * The cells are the cartesian product of the axes, in axis
 * insertion order with the LAST axis varying fastest; every cell
 * is named deterministically (`variant=opus, prompt=terse` — a
 * string value outside [A-Za-z0-9._/-] is JSON-quoted in the name,
 * so a hostile value cannot forge a second cell name or a log
 * line). Results come back in cell order, never completion order.
 *
 * Policy:
 *   - `maxParallel: N` bounds the branches in flight: cells run
 *     in waves of at most N branches (one `all()` fork per wave,
 *     so the journal's fork childRuns length is the proof), and
 *     the next wave starts only after the previous joins.
 *     Collect-all waves drive branches CONCURRENTLY (one
 *     branch-worker process per branch, up to the wave width
 *     bounded by the host worker cap, default 8,
 *     $AGENTTS_BRANCH_WORKERS) on the direct/muse adapters;
 *     fail-fast waves and the mock adapter drive sequentially
 *     (fail-fast cancels siblings before they start; mock
 *     canned answers are process-local). Absent = one wave,
 *     every cell (the
 *     `all()` default). N larger than the cell count is one wave.
 *   - `failFast: false` (the default, like `all()`) is
 *     collect-all: every cell runs, and the result is one
 *     MatrixOutcome per cell — `{ name, combo, ok: true, value }`
 *     or `{ name, combo, ok: false, error }` with the branch
 *     error as thrown. This is the variant/prompt evaluation
 *     shape: one bad variant never hides the rest of the table.
 *   - `failFast: true` returns bare MatrixCells on success and
 *     throws the FIRST cell failure (cell order) at the call
 *     site, named `matrix cell <name> failed: <message>` with
 *     the original error name preserved. Siblings after the
 *     failure in its wave are cancelled by the host (the join
 *     journal records them) and later waves never start — no
 *     trap of a cancelled or later cell ever dispatches. A
 *     CancellationError is rethrown unwrapped: cancelling the
 *     run is not a cell failure.
 *
 * `fn` runs inside the branch thunk `all()` invokes, so traps
 * inside `fn` suspend exactly as traps inside an `all()` branch
 * do, and the extractor sees them at their call sites in the
 * workflow file (a job spec must still be a string literal).
 * `fn` receives a fresh JSON-clean copy of the combo — mutating
 * it touches neither the returned combo nor any other cell — and
 * its return value is JSON-checked before it crosses the branch
 * boundary (returning undefined is a named cell failure, not a
 * silently dropped value).
 *
 * Everything is validated BEFORE any trap or fork: axes must be
 * a plain object with 1-8 axes, axis names matching
 * /^[A-Za-z][A-Za-z0-9_-]*$/, each axis 1-64 JSON-clean values
 * with no duplicates, at most 256 cells total; `fn` must be a
 * function; options must be a plain object carrying only
 * `maxParallel` (an integer >= 1) and/or `failFast` (a boolean)
 * — an unknown option key is refused named, because a typo'd
 * `failFastt` silently ignored would be policy NOT honored.
 * Every refusal throws synchronously naming the defect; nothing
 * has dispatched when it throws.
 */
export type MatrixAxes = Record<string, readonly unknown[]>;
export type MatrixCombo<A extends MatrixAxes> = { [K in keyof A]: A[K][number] };

export interface MatrixOptions {
  /** Max branches in flight (wave width). Absent = all cells. */
  maxParallel?: number;
  /** Throw the first cell failure, cancelling the rest. Default false (collect-all). */
  failFast?: boolean;
}

export interface MatrixCell<A extends MatrixAxes, T> {
  name: string;
  combo: MatrixCombo<A>;
  value: T;
}

export type MatrixOutcome<A extends MatrixAxes, T> =
  | { name: string; combo: MatrixCombo<A>; ok: true; value: T }
  | { name: string; combo: MatrixCombo<A>; ok: false; error: JsonValue };

const MAX_MATRIX_AXES = 8;
const MAX_MATRIX_AXIS_VALUES = 64;
const MAX_MATRIX_CELLS = 256;

function matrixPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function matrixValueName(v: unknown): string {
  if (typeof v === "string") {
    return /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(v) ? v : JSON.stringify(v);
  }
  if (v === null || typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

export function matrix<A extends MatrixAxes, T>(
  axes: A,
  fn: (combo: MatrixCombo<A>) => T,
  options: { failFast: true; maxParallel?: number },
): MatrixCell<A, T>[];
export function matrix<A extends MatrixAxes, T>(
  axes: A,
  fn: (combo: MatrixCombo<A>) => T,
  options?: { failFast?: false; maxParallel?: number },
): MatrixOutcome<A, T>[];
export function matrix(axes: unknown, fn: unknown, options?: unknown): unknown {
  const refuse = (detail: string): never => {
    throw new Error(`matrix refused: ${detail} — nothing dispatched`);
  };
  if (!matrixPlainObject(axes)) {
    refuse(`axes must be a plain object of axis name -> values (got ${axes === null ? "null" : Array.isArray(axes) ? "an array" : typeof axes})`);
  }
  const axisNames = Object.keys(axes as Record<string, unknown>);
  if (axisNames.length === 0) refuse("axes is empty — a matrix needs at least one axis (an empty fanout running nothing is a bug, not a result)");
  if (axisNames.length > MAX_MATRIX_AXES) refuse(`${axisNames.length} axes exceeds the cap of ${MAX_MATRIX_AXES}`);
  const cleanAxes: { name: string; values: unknown[] }[] = [];
  let cellCount = 1;
  for (const name of axisNames) {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) {
      refuse(`axis name ${JSON.stringify(name)} is invalid — an axis name must match /^[A-Za-z][A-Za-z0-9_-]*$/ (e.g. "variant", "prompt-style")`);
    }
    const raw = (axes as Record<string, unknown>)[name];
    if (!Array.isArray(raw)) refuse(`axis "${name}" must be an array of values (got ${raw === null ? "null" : typeof raw})`);
    if ((raw as unknown[]).length === 0) refuse(`axis "${name}" is empty — every axis needs at least one value`);
    if ((raw as unknown[]).length > MAX_MATRIX_AXIS_VALUES) {
      refuse(`axis "${name}" has ${(raw as unknown[]).length} values, over the cap of ${MAX_MATRIX_AXIS_VALUES}`);
    }
    const values: unknown[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < (raw as unknown[]).length; i++) {
      let clean: unknown;
      try {
        clean = toJsonValue((raw as unknown[])[i], `matrix axis "${name}" value`);
      } catch (e) {
        refuse(`axis "${name}" value ${i} is not JSON-clean (${e instanceof Error ? e.message : String(e)})`);
      }
      const key = JSON.stringify(clean);
      if (seen.has(key)) refuse(`axis "${name}" repeats value ${key} — duplicate values would run duplicate cells under one name`);
      seen.add(key);
      values.push(clean);
    }
    cellCount *= values.length;
    if (cellCount > MAX_MATRIX_CELLS) {
      refuse(`the axes multiply past the cap of ${MAX_MATRIX_CELLS} cells — split the matrix or trim an axis`);
    }
    cleanAxes.push({ name, values });
  }
  if (typeof fn !== "function") refuse(`the cell function must be a function (got ${fn === null ? "null" : typeof fn})`);
  let maxParallel: number | undefined;
  let failFast = false;
  if (options !== undefined) {
    if (!matrixPlainObject(options)) refuse(`options must be a plain object { maxParallel?, failFast? } (got ${options === null ? "null" : Array.isArray(options) ? "an array" : typeof options})`);
    for (const k of Object.keys(options as Record<string, unknown>)) {
      if (k !== "maxParallel" && k !== "failFast") {
        refuse(`unknown option "${k}" — the only options are maxParallel and failFast (a typo here would silently drop the policy)`);
      }
    }
    const o = options as Record<string, unknown>;
    if (o.maxParallel !== undefined) {
      if (typeof o.maxParallel !== "number" || !Number.isInteger(o.maxParallel) || o.maxParallel < 1) {
        refuse(`maxParallel must be an integer >= 1 (got ${JSON.stringify(o.maxParallel) ?? String(o.maxParallel)})`);
      }
      maxParallel = o.maxParallel as number;
    }
    if (o.failFast !== undefined) {
      if (typeof o.failFast !== "boolean") refuse(`failFast must be a boolean (got ${JSON.stringify(o.failFast) ?? String(o.failFast)})`);
      failFast = o.failFast as boolean;
    }
  }

  // Cartesian product, last axis varying fastest. Each combo is a
  // fresh JSON-clean copy, so cells share no mutable state.
  let combos: Record<string, unknown>[] = [{}];
  for (const axis of cleanAxes) {
    const next: Record<string, unknown>[] = [];
    for (const combo of combos) {
      for (const value of axis.values) {
        next.push(toJsonValue({ ...combo, [axis.name]: value }, "matrix combo") as Record<string, unknown>);
      }
    }
    combos = next;
  }
  const cells = combos.map((combo) => ({
    name: axisNames.map((n) => `${n}=${matrixValueName(combo[n])}`).join(", "),
    combo,
  }));

  const cellFn = fn as (combo: Record<string, unknown>) => unknown;
  const thunkFor = (cell: { name: string; combo: Record<string, unknown> }) => () => {
    try {
      const value = cellFn(toJsonValue(cell.combo, "matrix combo") as Record<string, unknown>);
      return {
        name: cell.name,
        combo: toJsonValue(cell.combo, "matrix combo"),
        value: toJsonValue(value, `matrix cell ${cell.name} result`),
      };
    } catch (e) {
      if (!failFast) throw e;
      const rec = (typeof e === "object" && e !== null ? e : {}) as { name?: unknown; message?: unknown };
      if (rec.name === "CancellationError") throw e;
      const msg =
        e instanceof Error
          ? e.message
          : typeof rec.message === "string"
            ? rec.message
            : typeof e === "string"
              ? e
              : (JSON.stringify(e) ?? String(e));
      const wrapped = new Error(`matrix cell ${cell.name} failed: ${msg}`);
      if (typeof rec.name === "string" && rec.name && rec.name !== "Error") wrapped.name = rec.name;
      throw wrapped;
    }
  };

  if (typeof all !== "function") {
    refuse("the core all() combinator is not available — matrix runs inside a workflow on the engine, not in a plain host process");
  }
  const waveSize = maxParallel ?? cells.length;
  const results: unknown[] = [];
  for (let start = 0; start < cells.length; start += waveSize) {
    const wave = cells.slice(start, start + waveSize);
    const thunks: (() => { name: string; combo: unknown; value: unknown })[] = [];
    for (const cell of wave) thunks.push(thunkFor(cell));
    if (failFast) {
      // Throws the first failure: later waves never start, and the
      // host cancels this wave's siblings after the failure.
      const values = all(thunks, true);
      for (let i = 0; i < wave.length; i++) {
        results.push({
          name: wave[i].name,
          combo: toJsonValue(wave[i].combo, "matrix combo"),
          value: values[i].value,
        });
      }
    } else {
      const outcomes = all(thunks, false);
      for (let i = 0; i < wave.length; i++) {
        const o = outcomes[i];
        if (o.ok) {
          results.push({
            name: wave[i].name,
            combo: toJsonValue(wave[i].combo, "matrix combo"),
            ok: true,
            value: o.value.value,
          });
        } else {
          results.push({
            name: wave[i].name,
            combo: toJsonValue(wave[i].combo, "matrix combo"),
            ok: false,
            error: o.error,
          });
        }
      }
    }
  }
  return results;
}

// ------------------------------------------------------------------ fanout
/**
 * Dynamic fanout / Send (next-slices slice 7): the branch count
 * and the branch inputs come from RUNTIME data — typically an
 * agent's output — not from axes written in the workflow.
 *
 *   // Branch function form: one parallel branch per item; the
 *   // function usually starts a child run (or a job/exec) per item.
 *   const outcomes = fanout(plan.tasks, (task) =>
 *     run<TaskInput, TaskResult>({
 *       workflow: "./task.ts",
 *       input: { counterFile, ...task },
 *     }),
 *   );
 *
 *   // Child-workflow form (Send): one child run per item, the
 *   // item IS the child's entry input. Supply both type
 *   // arguments; the workflow path must be a string literal so
 *   // the host can pin the child file with the parent's frozen
 *   // closure and extract the run contract (like run()).
 *   const outcomes = fanout<TaskInput, TaskResult>(
 *     plan.tasks, "./task.ts", { partialFailure: "collect-errors" });
 *
 * Results come back in INPUT order, never completion order, one
 * entry per item carrying its branch id + index + a copy of the
 * item. An empty items array is an empty result (no branch
 * spawns; the fanout still journals begin/done with count 0) —
 * an agent that decided "nothing to do" is a result, not a bug
 * (contrast matrix, whose axes are authored and must be
 * non-empty).
 *
 * Partial-failure policy (`options.partialFailure`):
 *   - "collect-errors" (the default; "continue" is an accepted
 *     alias, normalized to collect-errors in the journal):
 *     every branch runs; the result is one FanoutOutcome per
 *     item — `{ id, index, item, ok: true, value }` or
 *     `{ id, index, item, ok: false, error }`. One bad branch
 *     never hides the rest.
 *   - "fail-fast": success returns bare FanoutBranchResults;
 *     the FIRST branch failure (input order within its wave)
 *     throws at the call site, named
 *     `fanout "<name>" branch "<id>" failed: <message>` with
 *     the original error name preserved. Siblings after the
 *     failure in its wave are cancelled by the host (the join
 *     journal records them) and later waves never start.
 * A CancellationError is rethrown unwrapped under both
 * policies: cancelling the run is not a branch failure.
 *
 * `maxParallel: N` bounds branches in flight in waves of at
 * most N (one all() fork per wave, like matrix). Absent = one
 * wave, every branch. Collect-errors waves execute branches
 * CONCURRENTLY up to N (one branch-worker process per branch,
 * bounded by the host worker cap, default 8,
 * $AGENTTS_BRANCH_WORKERS; results still return in input
 * order) on the direct/muse adapters. Fail-fast waves drive
 * sequentially — first failure in input order, siblings
 * cancelled before they start — as do mock-adapter runs
 * (canned answers are process-local).
 *
 * Branch ids: `options.id(item, index)` when given (it runs
 * before anything spawns and must be pure), else the item's own
 * `id` field when the item is a plain object carrying a string
 * or number id, else the index. Ids must match
 * /^[A-Za-z0-9][A-Za-z0-9._/-]*$/, at most 128 chars, and be
 * UNIQUE within the fanout — a duplicate id would make the
 * per-branch journal record ambiguous, so it refuses named
 * before anything spawns.
 *
 * Caps + validation, all BEFORE any marker trap, fork, or
 * child: items must be an array of JSON-clean values, at most
 * `maxBranches` of them (default and hard cap 256; maxBranches
 * itself an integer in [1, 256]), items JSON at most 1 MiB;
 * the branch must be a function or a non-empty workflow path
 * string; options must be a plain object carrying only name /
 * partialFailure / maxParallel / maxBranches / id, each
 * well-typed (an unknown key is refused named — a typo'd
 * `partialFailur` silently ignored would be policy NOT
 * honored); name matches /^[A-Za-z][A-Za-z0-9_-]*$/. Every
 * refusal throws FanoutRefusal naming the defect; nothing has
 * spawned when it throws.
 *
 * Journal / query visibility: every transition fires a
 * host-owned marker trap (begin with count + policy + branch
 * ids, branch-ok / branch-failed per branch, done with
 * succeeded/failed counts, failed under fail-fast) — the host
 * journals fanout-* events (begin/done/failed in the parent
 * journal, per-branch outcomes in the branch journals) and
 * `agentts query` aggregates the tree and lists them, so
 * the fanout shape the agent chose and each branch's outcome
 * are provenance in the run record, on every adapter, mock
 * included. A fanout(...) call synthesizes the marker site at
 * extraction (see extract.ts), like saga; the child-workflow
 * form also synthesizes the run:<workflow> site from the
 * literal + type arguments, and the literal target joins the
 * frozen closure. Branch child runs are ordinary synchronous
 * children: deterministic `<trapId>/child` runIds, the
 * parent's namespace inherited, a held child holds the branch.
 *
 * Durability is the fork journal's: a driver killed mid-fanout
 * replays completed branches from their recorded outcomes (a
 * completed branch's effects do not re-run), resumes the
 * in-flight branch from its recorded traps, and starts the
 * branches that never started — exactly once per branch, as
 * far as trap recording reaches (a trap re-dispatched after a
 * crash between its effect and its journal record is
 * at-least-once, as exec/job/run already are).
 */
export type FanoutPartialFailure = "fail-fast" | "collect-errors" | "continue";

/** What a branch function learns about its branch. */
export interface FanoutBranchContext {
  /** The fanout's name (options.name, default "fanout"). */
  name: string;
  /** This branch's id (see the id rules above). */
  id: string;
  /** This branch's index in the items array. */
  index: number;
  /** Total branches in this fanout. */
  count: number;
}

export interface FanoutOptions<Item> {
  /** Fanout name for the journal/query record. Default "fanout". */
  name?: string;
  /** Partial-failure policy. Default "collect-errors". */
  partialFailure?: FanoutPartialFailure;
  /** Max branches in flight (wave width). Absent = all branches. */
  maxParallel?: number;
  /** Refuse more than this many items. Integer in [1, 256], default 256. */
  maxBranches?: number;
  /** Branch id per item; must be pure (runs before anything spawns). */
  id?: (item: Item, index: number) => string | number;
}

/** One successful branch (the fail-fast return shape). */
export interface FanoutBranchResult<Item, T> {
  id: string;
  index: number;
  item: Item;
  value: T;
}

/** One branch outcome (the collect-errors return shape). */
export type FanoutOutcome<Item, T> =
  | { id: string; index: number; item: Item; ok: true; value: T }
  | { id: string; index: number; item: Item; ok: false; error: JsonValue };

export type FanoutBranchFn<Item, T> = (item: Item, ctx: FanoutBranchContext) => T;

export type FanoutMarkerOp = "begin" | "branch-ok" | "branch-failed" | "done" | "failed";

/** The host-owned fanout marker trap's arg (see fanout()). */
export interface FanoutMarkerSpec {
  op: FanoutMarkerOp;
  fanout: string;
  count?: number;
  policy?: string;
  maxParallel?: number;
  branchIds?: string[];
  branchId?: string;
  index?: number;
  succeeded?: number;
  failed?: number;
  detail?: string;
}

/** What the host returns for a fanout marker trap. */
export interface FanoutMarkerResult {
  ok: boolean;
  op: FanoutMarkerOp;
  fanout: string;
  branchId?: string;
}

const MAX_FANOUT_BRANCHES = 256;
const MAX_FANOUT_ITEMS_JSON = 1024 * 1024;
const FANOUT_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const FANOUT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

function fanoutRefusal(detail: string): Error {
  const err = new Error(`fanout refused: ${detail} — nothing spawned`);
  err.name = "FanoutRefusal";
  return err;
}

function fanoutMarker(spec: FanoutMarkerSpec): void {
  trap(
    "fanout",
    withTrapSite(toJsonValue(spec, "fanout marker arg"), captureTrapSite()),
  );
}

export function fanout<Item, T>(
  items: readonly Item[],
  branch: FanoutBranchFn<Item, T>,
  options: FanoutOptions<Item> & { partialFailure: "fail-fast" },
): FanoutBranchResult<Item, T>[];
export function fanout<Item, T>(
  items: readonly Item[],
  branch: FanoutBranchFn<Item, T>,
  options?: FanoutOptions<Item> & { partialFailure?: "collect-errors" | "continue" },
): FanoutOutcome<Item, T>[];
export function fanout<Item, T>(
  items: readonly Item[],
  workflow: string,
  options: FanoutOptions<Item> & { partialFailure: "fail-fast" },
): FanoutBranchResult<Item, T>[];
export function fanout<Item, T>(
  items: readonly Item[],
  workflow: string,
  options?: FanoutOptions<Item> & { partialFailure?: "collect-errors" | "continue" },
): FanoutOutcome<Item, T>[];
export function fanout(items: unknown, branchOrWorkflow: unknown, options?: unknown): unknown {
  const refuse = (detail: string): never => {
    throw fanoutRefusal(detail);
  };
  // ---- options (validated first: the caps gate the items) ----
  let name = "fanout";
  let policy: "fail-fast" | "collect-errors" = "collect-errors";
  let maxParallel: number | undefined;
  let maxBranches = MAX_FANOUT_BRANCHES;
  let idFn: ((item: unknown, index: number) => unknown) | undefined;
  if (options !== undefined) {
    if (!matrixPlainObject(options)) {
      refuse(
        `options must be a plain object { name?, partialFailure?, maxParallel?, maxBranches?, id? } (got ${options === null ? "null" : Array.isArray(options) ? "an array" : typeof options})`,
      );
    }
    const o = options as Record<string, unknown>;
    for (const k of Object.keys(o)) {
      if (k !== "name" && k !== "partialFailure" && k !== "maxParallel" && k !== "maxBranches" && k !== "id") {
        refuse(`unknown option "${k}" — the only options are name, partialFailure, maxParallel, maxBranches and id (a typo here would silently drop the policy)`);
      }
    }
    if (o.name !== undefined) {
      if (typeof o.name !== "string" || o.name.length > 128 || !FANOUT_NAME_RE.test(o.name)) {
        refuse(`name ${JSON.stringify(o.name) ?? String(o.name)} is invalid — a fanout name must match ${FANOUT_NAME_RE} and be at most 128 chars (e.g. "judge-panel")`);
      }
      name = o.name as string;
    }
    if (o.partialFailure !== undefined) {
      if (o.partialFailure !== "fail-fast" && o.partialFailure !== "collect-errors" && o.partialFailure !== "continue") {
        refuse(
          `partialFailure must be "fail-fast", "collect-errors" or "continue" (got ${JSON.stringify(o.partialFailure) ?? String(o.partialFailure)}) — the policy is named, never guessed`,
        );
      }
      policy = o.partialFailure === "fail-fast" ? "fail-fast" : "collect-errors";
    }
    if (o.maxParallel !== undefined) {
      if (typeof o.maxParallel !== "number" || !Number.isInteger(o.maxParallel) || o.maxParallel < 1) {
        refuse(`maxParallel must be an integer >= 1 (got ${JSON.stringify(o.maxParallel) ?? String(o.maxParallel)})`);
      }
      maxParallel = o.maxParallel as number;
    }
    if (o.maxBranches !== undefined) {
      if (
        typeof o.maxBranches !== "number" ||
        !Number.isInteger(o.maxBranches) ||
        o.maxBranches < 1 ||
        o.maxBranches > MAX_FANOUT_BRANCHES
      ) {
        refuse(`maxBranches must be an integer in [1, ${MAX_FANOUT_BRANCHES}] (got ${JSON.stringify(o.maxBranches) ?? String(o.maxBranches)})`);
      }
      maxBranches = o.maxBranches as number;
    }
    if (o.id !== undefined) {
      if (typeof o.id !== "function") {
        refuse(`id must be a function (item, index) => string | number (got ${o.id === null ? "null" : typeof o.id})`);
      }
      idFn = o.id as (item: unknown, index: number) => unknown;
    }
  }
  // ---- branch target ----
  const workflow = typeof branchOrWorkflow === "string" ? branchOrWorkflow : null;
  if (workflow !== null) {
    if (!workflow || workflow.length > 512 || /[\u0000-\u001f\u007f]/.test(workflow)) {
      refuse(`workflow path ${JSON.stringify(workflow)} is invalid — a child-workflow fanout needs a non-empty path string literal (e.g. "./task.ts")`);
    }
  } else if (typeof branchOrWorkflow !== "function") {
    refuse(
      `the branch must be a function (item, ctx) => value or a child workflow path string literal (got ${branchOrWorkflow === null ? "null" : Array.isArray(branchOrWorkflow) ? "an array" : typeof branchOrWorkflow})`,
    );
  }
  // ---- items ----
  if (!Array.isArray(items)) {
    refuse(
      `items must be an array — the branch count comes from the data (got ${items === null ? "null" : typeof items}); wrap a single item in [item], or pass [] for no branches`,
    );
  }
  const itemList = items as unknown[];
  if (itemList.length > maxBranches) {
    refuse(
      `${itemList.length} items exceeds the cap of ${maxBranches} branches (maxBranches${maxBranches === MAX_FANOUT_BRANCHES ? `, hard cap ${MAX_FANOUT_BRANCHES}` : ""}) — split the fanout or raise maxBranches up to ${MAX_FANOUT_BRANCHES}`,
    );
  }
  const cleanItems: unknown[] = [];
  for (let i = 0; i < itemList.length; i++) {
    try {
      cleanItems.push(toJsonValue(itemList[i], `fanout item ${i}`));
    } catch (e) {
      refuse(`item ${i} is not JSON-clean (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  const itemsJson = JSON.stringify(cleanItems);
  if (itemsJson.length > MAX_FANOUT_ITEMS_JSON) {
    refuse(`items JSON is ${itemsJson.length} chars, over the cap of ${MAX_FANOUT_ITEMS_JSON} — pass references (artifact/store keys), not payloads, as branch inputs`);
  }
  // ---- branch ids ----
  const branchIds: string[] = [];
  const seenIds = new Map<string, number>();
  for (let i = 0; i < cleanItems.length; i++) {
    let rawId: unknown;
    if (idFn) {
      try {
        rawId = idFn(toJsonValue(cleanItems[i], `fanout item ${i}`), i);
      } catch (e) {
        refuse(`id(item, ${i}) threw (${e instanceof Error ? e.message : String(e)}) — the id function runs before anything spawns and must be pure`);
      }
    } else if (matrixPlainObject(cleanItems[i])) {
      const own = (cleanItems[i] as Record<string, unknown>).id;
      rawId = typeof own === "string" || typeof own === "number" ? own : i;
    } else {
      rawId = i;
    }
    if (typeof rawId !== "string" && typeof rawId !== "number") {
      refuse(`branch id for item ${i} must be a string or number (got ${rawId === null ? "null" : typeof rawId})`);
    }
    const id = String(rawId);
    if (id.length > 128 || !FANOUT_ID_RE.test(id)) {
      refuse(`branch id ${JSON.stringify(id)} for item ${i} is invalid — a branch id must match ${FANOUT_ID_RE} and be at most 128 chars`);
    }
    const first = seenIds.get(id);
    if (first !== undefined) {
      refuse(`duplicate branch id ${JSON.stringify(id)} (items ${first} and ${i}) — branch ids are unique within a fanout so the per-branch record is unambiguous; pass options.id to disambiguate`);
    }
    seenIds.set(id, i);
    branchIds.push(id);
  }
  if (typeof all !== "function") {
    refuse("the core all() combinator is not available — fanout runs inside a workflow on the engine, not in a plain host process");
  }

  const failFast = policy === "fail-fast";
  fanoutMarker({
    op: "begin",
    fanout: name,
    count: cleanItems.length,
    policy,
    ...(maxParallel !== undefined ? { maxParallel } : {}),
    branchIds,
  });

  const branchFn = workflow === null ? (branchOrWorkflow as (item: unknown, ctx: FanoutBranchContext) => unknown) : null;
  const thunkFor = (index: number) => () => {
    const id = branchIds[index];
    try {
      const itemCopy = toJsonValue(cleanItems[index], `fanout item ${index}`);
      const raw =
        workflow !== null
          ? trapAndRefreshBoundLocals(
              "run",
              withTrapSite(
                toJsonValue({ workflow, input: itemCopy }, "fanout child run arg"),
                captureTrapSite(),
              ),
            )
          : (branchFn as (item: unknown, ctx: FanoutBranchContext) => unknown)(itemCopy, {
              name,
              id,
              index,
              count: cleanItems.length,
            });
      const value = toJsonValue(raw, `fanout "${name}" branch "${id}" result`);
      fanoutMarker({ op: "branch-ok", fanout: name, branchId: id, index });
      return { id, index, item: toJsonValue(cleanItems[index], `fanout item ${index}`), value };
    } catch (e) {
      const rec = (typeof e === "object" && e !== null ? e : {}) as { name?: unknown; message?: unknown };
      if (rec.name === "CancellationError") throw e;
      const msg =
        e instanceof Error
          ? e.message
          : typeof rec.message === "string"
            ? rec.message
            : typeof e === "string"
              ? e
              : (JSON.stringify(e) ?? String(e));
      fanoutMarker({
        op: "branch-failed",
        fanout: name,
        branchId: id,
        index,
        detail: msg.slice(0, 500),
      });
      if (!failFast) throw e;
      const wrapped = new Error(`fanout "${name}" branch "${id}" failed: ${msg}`);
      if (typeof rec.name === "string" && rec.name && rec.name !== "Error") wrapped.name = rec.name;
      throw wrapped;
    }
  };

  const results: unknown[] = [];
  let succeeded = 0;
  let failed = 0;
  try {
    const waveSize = maxParallel ?? Math.max(cleanItems.length, 1);
    for (let start = 0; start < cleanItems.length; start += waveSize) {
      const waveIndexes: number[] = [];
      for (let i = start; i < Math.min(start + waveSize, cleanItems.length); i++) waveIndexes.push(i);
      const thunks = waveIndexes.map((i) => thunkFor(i));
      if (failFast) {
        const values = all(thunks, true);
        for (let i = 0; i < waveIndexes.length; i++) {
          results.push(values[i]);
          succeeded++;
        }
      } else {
        const outcomes = all(thunks, false);
        for (let i = 0; i < waveIndexes.length; i++) {
          const index = waveIndexes[i];
          const o = outcomes[i];
          if (o.ok) {
            succeeded++;
            results.push({ id: branchIds[index], index, item: toJsonValue(cleanItems[index], `fanout item ${index}`), ok: true, value: o.value.value });
          } else {
            failed++;
            results.push({ id: branchIds[index], index, item: toJsonValue(cleanItems[index], `fanout item ${index}`), ok: false, error: o.error });
          }
        }
      }
    }
  } catch (e) {
    const rec = (typeof e === "object" && e !== null ? e : {}) as { name?: unknown };
    if (rec.name !== "CancellationError") {
      fanoutMarker({
        op: "failed",
        fanout: name,
        detail: (e instanceof Error ? e.message : String(e)).slice(0, 500),
      });
    }
    throw e;
  }
  fanoutMarker({ op: "done", fanout: name, succeeded, failed });
  return results;
}


// ---------------------------------------------------------------- toolCall
/**
 * Agent tool-call trap (PM sequence 2026-12-23b slice 1): a typed
 * tool invocation as a durable, host-owned trap. The workflow
 * names a tool and passes JSON input; it never names a command.
 * An operator registers what a tool IS per namespace:
 * `agentts tool add <name> --cmd CMD [--arg A ...]`. The host
 * runs the registered command with the input JSON on stdin and
 * parses stdout as the JSON output (empty stdout = null).
 * Every attempt is journaled (`tool-call-attempt`, then
 * `tool-call-done` / `tool-call-failed`); the result is the
 * trap result, so a completed call is never re-executed on
 * resume/restart. Retry policy is per call: `retry.maxAttempts`
 * (1-5, default 1) re-runs on non-zero exit, timeout, or
 * non-JSON stdout, with optional `backoffMs` between attempts —
 * a tool with side effects therefore runs at-least-once across
 * retries/kills mid-attempt, exactly-once once its result is
 * journaled. `cache: true` opts into the cross-run result cache
 * (<stateDir>/tool-cache/<namespace>/, keyed by tool + registered
 * command + canonical input): a hit is named (`cacheHit: true`
 * in the result and journal) and the tool does not run. Only a
 * successful result is cached. Unknown tool, corrupt registry,
 * secret-named input keys (any depth), oversize input, and
 * malformed retry/timeout refuse named ToolCallRefusal before
 * anything runs; exhausting attempts throws ToolCallFailed
 * naming the tool, attempts, and last failure. Host-owned:
 * every adapter (mock included) executes the real registered
 * command — a mock run is not a simulated tool.
 */
export interface ToolCallRetry {
  maxAttempts: number;
  backoffMs?: number;
}
export interface ToolCallSpec {
  tool: string;
  input?: JsonValue;
  retry?: ToolCallRetry;
  cache?: boolean;
  timeoutMs?: number;
}
export interface ToolCallResult {
  tool: string;
  output: JsonValue;
  attempts: number;
  cacheHit: boolean;
}
export function toolCall(spec: ToolCallSpec): ToolCallResult {
  if (!spec || typeof spec.tool !== "string" || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(spec.tool)) {
    throw new Error(
      `toolCall tool ${JSON.stringify(spec?.tool)} is invalid — a tool name must match /^[A-Za-z][A-Za-z0-9_-]*$/ (register it with: agentts tool add <name> --cmd CMD)`,
    );
  }
  return trapAndRefreshBoundLocals("toolCall", withTrapSite(toJsonValue(spec, "toolCall arg"), captureTrapSite())) as ToolCallResult;
}


// ----------------------------------------------------------------- handoff
/**
 * Multi-agent handoff trap (PM sequence 2026-12-23b slice 2):
 * a run hands off to another agent/workflow with a context
 * packet and a return channel, as one durable host-owned
 * trap. `to` is a child workflow path and MUST be a string
 * literal (like run()/fanout child form): extraction refuses
 * a non-literal named, and the literal pins the child file
 * in the parent's frozen closure at submit. The child run
 * receives the packet `{ handoffId, fromRunId, agent?,
 * context }` as its entry input (handoffId is the trapId —
 * deterministic, so a re-dispatch after a kill resumes the
 * same child, never a second one) and its result returns
 * over the return channel as `{ to, agent?, childRunId,
 * contextHash, result, returned: true }`. `agent` names the
 * receiving agent persona for the journal/packet (the child
 * workflow is the code; the agent is who it acts as).
 * Journal: `handoff-begin` (to/agent/contextHash/childRunId
 * — the context itself rides the child input, only its hash
 * journals in the parent), then `handoff-return` (resultHash)
 * or `handoff-failed` (child failure, rethrown catchable
 * named HandoffFailed with the child's message). A child
 * held at a gate holds the parent (the gate is answerable
 * under the child runId / via the parent's inbox held-child
 * item); namespace, owner, and launchedBy inherit like a
 * run() child. Secret-named context keys, oversize context,
 * a bad agent name, an unknown returnChannel, and a missing
 * child file refuse named HandoffRefusal before anything
 * starts. `returnChannel` is `"result"` (the only channel
 * today; anything else refuses named rather than silently
 * detaching). Host-owned: mock included.
 */
export interface HandoffSpec {
  to: string;
  agent?: string;
  context: JsonObject;
  returnChannel?: string;
}
/** The packet the receiving workflow gets as entry input. */
export interface HandoffPacket {
  handoffId: string;
  fromRunId: string;
  agent?: string;
  context: JsonObject;
}
export interface HandoffResult {
  to: string;
  agent?: string;
  childRunId: string;
  contextHash: string;
  result: JsonValue;
  returned: boolean;
}
export function handoff(spec: HandoffSpec): HandoffResult {
  if (!spec || typeof spec.to !== "string" || !spec.to) {
    throw new Error(
      `handoff to ${JSON.stringify(spec?.to)} is invalid — write handoff({ to: "./child.ts", context: {...} }) with a string-literal child workflow path`,
    );
  }
  return trapAndRefreshBoundLocals("handoff", withTrapSite(toJsonValue(spec, "handoff arg"), captureTrapSite())) as HandoffResult;
}


// ------------------------------------------------------------- evalHarness
/**
 * Eval harness trap (PM sequence 2026-12-23b slice 3): score
 * a run output against a rubric inline, gate on a threshold,
 * as one durable host-owned trap. Scoring is deterministic
 * host-side checks (no model call): each criterion is
 * `{ criterion, weight?, check }` with check kind one of
 * `contains` / `notContains` (value), `regex` (pattern),
 * `equals` (value, against the string output or its JSON),
 * `minLength` (min chars), `jsonField` (field dot-path in an
 * object output, optional value equality). A criterion
 * scores 0 or 1; the eval score is the weighted mean.
 * At/above `threshold` (0-1) the trap returns
 * `{ name, score, threshold, passed: true, overridden:
 * false, scores }` and journals `eval-scored` with the
 * per-criterion scores (the output itself never journals —
 * only its hash). Below threshold the run PARKS held named
 * (`eval-parked` journaled with scores, inbox lists it with
 * options override/fail): `agentts inbox resume <runId>
 * '{"answer":"override"}'` (or deliver-gate) resumes with
 * `passed: false, overridden: true` journaled
 * `eval-overridden`; `"fail"` throws catchable
 * `EvalBelowThreshold` naming score/threshold/scores.
 * `onFail: "throw"` skips the park and throws immediately.
 * Malformed rubric/threshold/check, invalid regex, duplicate
 * criteria, secret-named output keys, and oversize output
 * refuse named `EvalRefusal` before anything scores.
 * Host-owned: mock included, identical scoring.
 */
export interface EvalCheck {
  kind: string;
  value?: string;
  pattern?: string;
  field?: string;
  min?: number;
}
export interface EvalCriterion {
  criterion: string;
  weight?: number;
  check: EvalCheck;
}
export interface EvalSpec {
  name: string;
  output: JsonValue;
  rubric: EvalCriterion[];
  threshold: number;
  onFail?: string;
}
export interface EvalScore {
  criterion: string;
  score: number;
  weight: number;
  detail: string;
}
export interface EvalResult {
  name: string;
  score: number;
  threshold: number;
  passed: boolean;
  overridden: boolean;
  scores: EvalScore[];
}
export function evalHarness(spec: EvalSpec): EvalResult {
  if (!spec || typeof spec.name !== "string" || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(spec.name)) {
    throw new Error(
      `evalHarness name ${JSON.stringify(spec?.name)} is invalid — an eval name must match /^[A-Za-z][A-Za-z0-9_-]*$/`,
    );
  }
  return trapAndRefreshBoundLocals("evalHarness", withTrapSite(toJsonValue(spec, "evalHarness arg"), captureTrapSite())) as EvalResult;
}


// ------------------------------------------------------------- pinVersions
/**
 * Prompt/version pinning (PM sequence 2026-12-23b slice 4):
 * a workflow pins its prompt + model versions as a durable
 * host-owned trap; drift is named at resume, never silently
 * absorbed. `pinVersions({ promptName, promptVersion,
 * promptHash?, modelName, modelVersion })` journals
 * `version-pinned` and returns the pin with
 * `registryChecked`. Two drift checks run on every pin trap
 * (so a pin after a gate/sleep/kill resume re-checks):
 * (1) same-run: an earlier pin in this run with a different
 * prompt/model name, version, or hash throws catchable
 * `VersionDriftRefusal` naming pinned vs presented, journaled
 * `version-drift`; (2) operator registry: when the namespace
 * has a pin registry (`agentts pin set --prompt name@version
 * [--prompt-hash HEX] --model name@version`, `pin list`,
 * `pin clear` over `<stateDir>/pins/<namespace>.json`), a
 * pin that differs from the registry refuses the same way —
 * the operator moving the registry while a run is held makes
 * the resumed pin drift-refuse instead of running against a
 * prompt/model it did not start with. No registry =
 * `registryChecked: false`, the journal pin is the record
 * (named, not silent). A corrupt registry fails closed.
 * Malformed names/versions/hash refuse named `PinRefusal`
 * before anything journals. Host-owned: mock included.
 */
export interface PinSpec {
  promptName: string;
  promptVersion: string;
  promptHash?: string;
  modelName: string;
  modelVersion: string;
}
export interface PinResult {
  pinned: boolean;
  promptName: string;
  promptVersion: string;
  modelName: string;
  modelVersion: string;
  registryChecked: boolean;
}
export function pinVersions(spec: PinSpec): PinResult {
  if (!spec || typeof spec.promptName !== "string" || typeof spec.modelName !== "string") {
    throw new Error(
      `pinVersions needs { promptName, promptVersion, modelName, modelVersion } (got ${JSON.stringify(spec)})`,
    );
  }
  return trapAndRefreshBoundLocals("pinVersions", withTrapSite(toJsonValue(spec, "pinVersions arg"), captureTrapSite())) as PinResult;
}


// -------------------------------------------------------- structuredOutput
/**
 * Structured output validation trap (PM sequence
 * 2026-12-23b slice 5): schema-validate agent output with a
 * bounded repair loop, as one durable host-owned trap.
 * `structuredOutput({ name, output, schema, repair?,
 * onExhausted? })` validates `output` against the JSON
 * Schema (AJV, the same validator as the trap boundary).
 * On failure it applies deterministic repairs and
 * re-validates, up to `repair.maxAttempts` total attempts
 * (1-5, default 3): strip markdown code fences + parse a
 * JSON string, coerce numeric/boolean strings to the
 * schema-declared types, fill schema `default`s, and drop
 * unknown properties when `additionalProperties: false`.
 * Every failed attempt journals `structured-repair` with
 * the issues and repairs applied; success journals
 * `structured-validated` and returns `{ name, output,
 * attempts, repaired, acceptedInvalid: false, issues: [] }`
 * with the (possibly repaired) output. Exhausting attempts
 * PARKS held named (`structured-parked` with the final
 * issues; inbox options accept/fail): accept resumes with
 * the last output flagged `acceptedInvalid: true` journaled
 * `structured-accepted`; fail throws catchable
 * `StructuredOutputInvalid` naming the issues.
 * `onExhausted: "throw"` skips the park. An invalid schema,
 * any `$ref` (no external fetching, ever), oversize
 * output/schema, secret-named output keys, and malformed
 * repair options refuse named `StructuredRefusal` before
 * anything validates. Host-owned: mock included.
 */
export interface StructuredRepair {
  maxAttempts: number;
}
export interface StructuredSpec {
  name: string;
  output: JsonValue;
  schema: JsonObject;
  repair?: StructuredRepair;
  onExhausted?: string;
}
export interface StructuredResult {
  name: string;
  output: JsonValue;
  attempts: number;
  repaired: boolean;
  acceptedInvalid: boolean;
  issues: string[];
}
export function structuredOutput(spec: StructuredSpec): StructuredResult {
  if (!spec || typeof spec.name !== "string" || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(spec.name)) {
    throw new Error(
      `structuredOutput name ${JSON.stringify(spec?.name)} is invalid — a name must match /^[A-Za-z][A-Za-z0-9_-]*$/`,
    );
  }
  return trapAndRefreshBoundLocals("structuredOutput", withTrapSite(toJsonValue(spec, "structuredOutput arg"), captureTrapSite())) as StructuredResult;
}


// ---------------------------------------------------------- compactContext
/**
 * Context compaction trap (PM sequence 2026-12-23b slice 6):
 * summarize a long context durably, original retained, as
 * host-owned traps. `compactContext({ name, messages,
 * maxChars?, keepLast? })` stores the original messages
 * content-addressed under `<stateDir>/context/<namespace>/`
 * and returns `{ name, summary, originalHash,
 * originalChars, summaryChars, messageCount, kept }`:
 * `kept` is the last `keepLast` messages verbatim (default
 * 2); the summary is a deterministic extractive digest of
 * the rest (first sentence per message, role-prefixed,
 * capped at `maxChars` default 2000) — named extractive,
 * not a model summary. `context-compacted` journals the
 * hash + sizes (never the content). The original is
 * retrievable exactly: in-workflow
 * `retrieveContext({ originalHash })`, or operator-side
 * `agentts context get <hash>` / `context list`. Compaction
 * is idempotent by content hash (same messages, same hash,
 * stored once) and survives kill/restart — the summary is
 * the trap result, the original is on disk. Bad roles
 * (system/user/assistant/tool only), empty/oversize
 * message lists, unknown fields, a malformed/traversal
 * hash, an unknown hash, and a corrupt store refuse named
 * `ContextRefusal`. Host-owned: mock included.
 */
export interface ContextMessage {
  role: string;
  content: string;
}
export interface CompactSpec {
  name: string;
  messages: ContextMessage[];
  maxChars?: number;
  keepLast?: number;
}
export interface CompactResult {
  name: string;
  summary: string;
  originalHash: string;
  originalChars: number;
  summaryChars: number;
  messageCount: number;
  kept: ContextMessage[];
}
export interface RetrieveContextSpec {
  originalHash: string;
}
export interface RetrieveContextResult {
  originalHash: string;
  messages: ContextMessage[];
}
export function compactContext(spec: CompactSpec): CompactResult {
  if (!spec || typeof spec.name !== "string" || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(spec.name)) {
    throw new Error(
      `compactContext name ${JSON.stringify(spec?.name)} is invalid — a name must match /^[A-Za-z][A-Za-z0-9_-]*$/`,
    );
  }
  return trapAndRefreshBoundLocals("compactContext", withTrapSite(toJsonValue(spec, "compactContext arg"), captureTrapSite())) as CompactResult;
}
export function retrieveContext(spec: RetrieveContextSpec): RetrieveContextResult {
  return trapAndRefreshBoundLocals("retrieveContext", withTrapSite(toJsonValue(spec, "retrieveContext arg"), captureTrapSite())) as RetrieveContextResult;
}


// ------------------------------------------------------------- sandboxExec
/**
 * Agent sandbox exec (PM sequence 2026-12-23b slice 7):
 * exec trap in an isolated sandbox with resource caps and
 * named refusals, host-owned. `sandboxExec({ cmd, args?,
 * cwd?, caps?, env?, allowPaths? })` runs `cmd` (bare name
 * resolved on PATH, or absolute under /usr/bin, /bin,
 * /usr/local/bin — a relative-path command refuses) with:
 * cwd confined to the namespace sandbox root
 * (`<stateDir>/sandbox/<namespace>/`, created on demand;
 * a relative cwd resolves inside it) or an explicit
 * `allowPaths` directory — a cwd escaping either (including
 * via `..` or symlinks, realpath-checked) refuses named
 * `SandboxRefusal` before anything runs; a scrubbed env
 * (PATH, HOME/TMPDIR = sandbox root, plus declared `env`
 * string vars — secret-named keys refuse); and caps
 * `wallMs` (default 30000), `maxOutputBytes` (default
 * 65536), `maxMemoryMb` (default 512, enforced with
 * `ulimit -v`). A cap trip throws catchable
 * `SandboxCapExceeded` naming the cap, journaled
 * `sandbox-cap`; a normal exit (any code) returns
 * `{ stdout, stderr, exitCode, wallMs, truncated: false }`
 * journaled `sandbox-exec` (cmd + caps + exit + output
 * bytes; args themselves never journal). Stated limit: this
 * is process/cwd/env/resource isolation on the host, not a
 * kernel sandbox (no namespaces/seccomp) — a command can
 * still read world-readable files by absolute path; use
 * allowPaths + caps as blast-radius bounds, not a security
 * boundary against hostile code. Host-owned: mock included
 * (the command really runs).
 */
export interface SandboxCaps {
  wallMs?: number;
  maxOutputBytes?: number;
  maxMemoryMb?: number;
}
export interface SandboxSpec {
  cmd: string;
  args?: string[];
  cwd?: string;
  caps?: SandboxCaps;
  env?: JsonObject;
  allowPaths?: string[];
}
export interface SandboxResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  wallMs: number;
  truncated: boolean;
}
export function sandboxExec(spec: SandboxSpec): SandboxResult {
  if (!spec || typeof spec.cmd !== "string" || !spec.cmd) {
    throw new Error(
      `sandboxExec cmd ${JSON.stringify(spec?.cmd)} is invalid — write sandboxExec({ cmd: "python3", args: [...] })`,
    );
  }
  return trapAndRefreshBoundLocals("sandboxExec", withTrapSite(toJsonValue(spec, "sandboxExec arg"), captureTrapSite())) as SandboxResult;
}

// ---------------------------------------------------------------- modelCall
/**
 * Model-call trap (PM sequence 2026-12-23c slice 1): a durable
 * LLM invocation as a host-owned trap. The workflow names a
 * provider and a model and passes a prompt; it never names a
 * command or a credential. An operator registers what a
 * provider IS per namespace:
 * `agentts provider add <name> --cmd CMD [--arg A ...]`. The
 * host runs the registered command with JSON on stdin —
 * `{model, prompt, system?, temperature?, maxTokens?}` (only
 * the fields the call set) — and parses stdout as JSON
 * `{text, usage?: {inputTokens, outputTokens}}`; anything
 * else (non-zero exit, timeout, non-JSON, missing/non-string
 * text, malformed usage, unknown output fields) is a failed
 * attempt. Every attempt is journaled
 * (`model-call-attempt`, then `model-call-done` /
 * `model-call-failed`) with the provider-reported usage when
 * present — usage absent is `usage: null`, named unknown,
 * never fabricated zeros; the model-call events carry no
 * prompt/system/text (a request hash instead). The result is the trap result, so a
 * completed call is never re-executed on resume/restart.
 * Retry policy is per call: `retry.maxAttempts` (1-5,
 * default 1) with optional `backoffMs` — a provider call
 * therefore runs at-least-once across retries/kills
 * mid-attempt, exactly-once once its result is journaled.
 * `cache: true` opts into the cross-run result cache
 * (<stateDir>/model-cache/<namespace>/, keyed by provider +
 * registered command + canonical request): a hit is named
 * (`cacheHit: true` in the result and journal, with the
 * cached usage) and the provider does not run. Only a
 * successful result is cached. Unknown provider, corrupt
 * registry, secret-named fields, oversize prompt/system,
 * and malformed model/temperature/maxTokens/retry/timeout
 * refuse named ModelCallRefusal before anything runs;
 * exhausting attempts throws ModelCallFailed naming the
 * provider, model, attempts, and last failure. Host-owned:
 * every adapter (mock included) executes the real registered
 * command — a mock run is not a simulated model. The provider
 * child env is scrubbed to PATH + AGENTTS_PROVIDER /
 * AGENTTS_MODEL / AGENTTS_NAMESPACE: the registered command
 * owns its credentials (reads its own config); the host
 * passes none.
 */
export interface ModelCallRetry {
  maxAttempts: number;
  backoffMs?: number;
}
export interface ModelCallSpec {
  provider: string;
  model: string;
  prompt: string;
  system?: string;
  temperature?: number;
  maxTokens?: number;
  retry?: ModelCallRetry;
  cache?: boolean;
  timeoutMs?: number;
}
export interface ModelCallUsage {
  inputTokens: number;
  outputTokens: number;
}
export interface ModelCallResult {
  provider: string;
  model: string;
  text: string;
  usage: ModelCallUsage | null;
  attempts: number;
  cacheHit: boolean;
}
export function modelCall(spec: ModelCallSpec): ModelCallResult {
  if (!spec || typeof spec.provider !== "string" || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(spec.provider)) {
    throw new Error(
      `modelCall provider ${JSON.stringify(spec?.provider)} is invalid — a provider name must match /^[A-Za-z][A-Za-z0-9_-]*$/ (register it with: agentts provider add <name> --cmd CMD)`,
    );
  }
  return trapAndRefreshBoundLocals("modelCall", withTrapSite(toJsonValue(spec, "modelCall arg"), captureTrapSite())) as ModelCallResult;
}


// ---------------------------------------------------------------- guardrail
/**
 * Guardrail trap (PM sequence 2026-12-23c slice 2): a policy
 * check on agent input/output as one durable host-owned
 * trap. `guardrail({ text, rules, direction? })` applies
 * named rules in order to the evolving text; each rule is
 * `{ name, pattern, action, replacement? }` where `pattern`
 * is a regex string (compiled global, case-sensitive, no
 * flags field) and `action` is `"block"` or `"redact"`.
 * `direction` is `"input"` (default) or `"output"` and is
 * named in every journal event and throw, so an input block
 * and an output block are never confused. A redact rule
 * replaces every match with `replacement` (default
 * `"[REDACTED]"`, literal — no `$` substitution) and the
 * trap returns `{ text, redactions: [{rule, count}] (only
 * rules that matched), checked: [every rule name] }`;
 * each redaction journals `guardrail-redacted` with rule +
 * count + direction + the original text hash, and a pass
 * journals `guardrail-checked` with the checked names —
 * the guardrail events never carry the text or the matched
 * content. A block rule that matches throws catchable
 * `GuardrailBlocked` naming the rule and direction,
 * journaled `guardrail-blocked` with rule + direction +
 * match count + text hash only: blocked content is never
 * returned and never appears in a guardrail event, the
 * trap result, or the throw. (The generic trap event
 * carries the author spec like every trap arg; the
 * guardrail record itself is hash + rule only.) Rules are
 * validated whole before any applies — invalid regex,
 * empty/oversize rule list, duplicate or secret-named rule
 * name, bad action/direction, a replacement on a block
 * rule, secret-named or unknown fields, and direct-trap
 * garbage refuse named `GuardrailRefusal` and nothing
 * passes, not even a partially redacted text. Regex safety
 * caps, all named refusals: pattern at most 512 chars,
 * text at most 32768 chars, at most 32 rules, replacement
 * at most 64 chars, redacted result at most 131072 chars.
 * The caps bound input size, not regex complexity — a
 * catastrophic-backtracking pattern can still stall the
 * host dispatch, so patterns are author-trusted policy,
 * not untrusted input. Host-owned: mock included,
 * identical checks.
 */
export interface GuardrailRule {
  name: string;
  pattern: string;
  action: "block" | "redact";
  replacement?: string;
}
export interface GuardrailSpec {
  text: string;
  rules: GuardrailRule[];
  direction?: "input" | "output";
}
export interface GuardrailRedaction {
  rule: string;
  count: number;
}
export interface GuardrailResult {
  text: string;
  redactions: GuardrailRedaction[];
  checked: string[];
}
export function guardrail(spec: GuardrailSpec): GuardrailResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `guardrail spec ${JSON.stringify(spec)} is invalid — write guardrail({ text, rules: [{ name, pattern, action }] })`,
    );
  }
  return trapAndRefreshBoundLocals("guardrail", withTrapSite(toJsonValue(spec, "guardrail arg"), captureTrapSite())) as GuardrailResult;
}

// ---------------------------------------------------------- grounded-answer
/**
 * Grounded-answer trap (PM sequence 2026-12-23c slice 3):
 * an answer must cite its retrieved sources, as one durable
 * host-owned trap. `groundedAnswer({ answer, sources,
 * claims, minCitedRatio?, onFail? })` where each source is
 * `{ id, text?, title? }` and each claim is `{ text,
 * sourceIds }`. A claim is cited when it names at least one
 * known source id; the cited ratio is cited claims / all
 * claims and must reach `minCitedRatio` (default 1 — every
 * claim cited), and no claim may name an unknown source id.
 * A pass returns `{ answer, claims, citedRatio, sources:
 * [source ids], overridden: false, uncitedClaimIndexes,
 * unknownSourceIds }` and journals `grounded-answer-checked`
 * with counts + cited ratio + answer/claims hashes + source
 * ids — never raw claim or source text. A fail PARKS held
 * named (`grounded-answer-parked` journaled with the uncited
 * claim indexes + unknown source ids + counts + hashes,
 * raw claim text absent from the event, the question, and
 * any throw; the generic trap event carries the author spec
 * like every trap arg): the inbox offers override/fail —
 * override resumes with `overridden: true` journaled
 * `grounded-answer-overridden`, fail (or `onFail: "throw"`)
 * throws catchable `GroundedAnswerParked` naming the uncited
 * claim indexes and unknown source ids. Empty claims or
 * sources, a duplicate source id, a ratio outside [0, 1],
 * bad onFail, secret-named or unknown fields (top, source,
 * or claim), oversize input, and direct-trap garbage refuse
 * named `GroundedAnswerRefusal` and nothing passes. Caps,
 * all named refusals: answer 32768 chars, 64 sources (id
 * 128 chars, title 512, text 8192), 128 claims (text 4096
 * chars, 64 sourceIds each). Host-owned: mock included,
 * identical checks.
 */
export interface GroundedSource {
  id: string;
  text?: string;
  title?: string;
}
export interface GroundedClaim {
  text: string;
  sourceIds: string[];
}
export interface GroundedAnswerSpec {
  answer: string;
  sources: GroundedSource[];
  claims: GroundedClaim[];
  minCitedRatio?: number;
  onFail?: "park" | "throw";
}
export interface GroundedAnswerResult {
  answer: string;
  claims: GroundedClaim[];
  citedRatio: number;
  sources: string[];
  overridden: boolean;
  uncitedClaimIndexes: number[];
  unknownSourceIds: string[];
}
export function groundedAnswer(spec: GroundedAnswerSpec): GroundedAnswerResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `groundedAnswer spec ${JSON.stringify(spec)} is invalid — write groundedAnswer({ answer, sources: [{ id }], claims: [{ text, sourceIds }] })`,
    );
  }
  return trapAndRefreshBoundLocals("groundedAnswer", withTrapSite(toJsonValue(spec, "groundedAnswer arg"), captureTrapSite())) as GroundedAnswerResult;
}

// --------------------------------------------------- approval-escalation
/**
 * Approval-escalation trap (PM sequence 2026-12-23c slice 4):
 * a timed human approval with an escalation chain, as one
 * durable host-owned trap. `approvalEscalation({ question,
 * chain, escalateAfterMs, expiresAfterMs, onExpire? })`
 * parks held named (`approval-parked` journaled with the
 * chain, current approver, question hash, requested/expiry
 * instants, and the next wake instant; the inbox question
 * carries the question text for the human). The inbox offers
 * approve/reject for the CURRENT approver — approve returns
 * `{ approved: true, approver, level, escalations,
 * expired: false, rejected: false, chain, questionHash,
 * requestedAt, decidedAt }` journaled `approval-approved`,
 * reject returns the same shape with `approved: false,
 * rejected: true` journaled `approval-rejected`. While it
 * waits, each `escalateAfterMs` interval with no answer
 * escalates to the next name in `chain` (`approval-escalated`
 * journaled per level, question re-aimed at the new
 * approver); a `queue run` drive sweeps held approvals whose
 * wake instant passed and re-drives them, so escalation and
 * expiry fire with no polling daemon, across process exits.
 * At `expiresAfterMs` the approval EXPIRES named:
 * `approval-expired` journaled and catchable
 * `ApprovalExpired` thrown (a late queued answer is
 * discarded, named in the event), or with
 * `onExpire: "reject"` the result returns `approved: false,
 * expired: true`. Empty/duplicate/secret-named chain names,
 * non-positive or out-of-range intervals, an expiry that
 * cannot outlive the first escalation (chain longer than
 * one), bad onExpire, secret-named or unknown fields,
 * oversize question, and direct-trap garbage refuse named
 * `ApprovalRefusal` and nothing is asked. Caps, all named
 * refusals: question 4096 chars, chain 16 names of 64
 * chars, intervals integer ms in [1, 2592000000] (30d).
 * Host-owned: mock included, identical checks.
 */
export interface ApprovalEscalationSpec {
  question: string;
  chain: string[];
  escalateAfterMs: number;
  expiresAfterMs: number;
  onExpire?: "throw" | "reject";
}
export interface ApprovalEscalationResult {
  approved: boolean;
  approver: string;
  level: number;
  escalations: number;
  expired: boolean;
  rejected: boolean;
  chain: string[];
  questionHash: string;
  requestedAt: string;
  decidedAt: string;
}
export function approvalEscalation(spec: ApprovalEscalationSpec): ApprovalEscalationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `approvalEscalation spec ${JSON.stringify(spec)} is invalid — write approvalEscalation({ question, chain: ["alice", "bob"], escalateAfterMs, expiresAfterMs })`,
    );
  }
  return trapAndRefreshBoundLocals("approvalEscalation", withTrapSite(toJsonValue(spec, "approvalEscalation arg"), captureTrapSite())) as ApprovalEscalationResult;
}

// ---------------------------------------------------------- trace-span
/**
 * Trace-span trap (PM sequence 2026-12-23c slice 5):
 * durable named spans with attributes for agent
 * observability, as one host-owned trap.
 * `traceSpan({ op: "start", name, spanId?, parentSpanId?,
 * attributes? })` opens a span and returns `{ spanId, name,
 * parentSpanId, depth, status: "open", startedAt,
 * attributes }`, journaled `trace-span-started`;
 * `traceSpan({ op: "end", spanId, status?, attributes? })`
 * closes it and returns the same shape with `status:
 * "ok" | "error"`, `durationMs`, and `endedAt`, journaled
 * `trace-span-ended` (end attributes merge over start
 * attributes). Without an explicit `spanId` the host mints a
 * deterministic one from the trap, so a replayed start/end
 * after a kill returns the same span and journals nothing
 * twice; an open span survives SIGKILL in the journal and
 * ends on the restarted drive with its real duration. A
 * parent must be a span already started (and not yet ended)
 * in the same run — depth is derived host-side and the
 * timeline renders the span tree indented by depth.
 * Attributes are a flat map of string/number/boolean.
 * Unknown parent, child of an ended span, duplicate spanId,
 * ending an unknown or already-ended span, bad op/status,
 * op-mismatched fields (status on start, name/parent on
 * end), secret-named or unknown fields (top or attribute
 * key), oversize input, and direct-trap garbage refuse
 * named `TraceSpanRefusal` and nothing is recorded. Caps,
 * all named refusals: name/spanId 128 chars, depth 32, 32
 * attributes (key 64 chars, string value 512 chars).
 * Host-owned: mock included, identical checks.
 */
export interface TraceSpanSpec {
  op: "start" | "end";
  name?: string;
  spanId?: string;
  parentSpanId?: string;
  status?: "ok" | "error";
  attributes?: Record<string, string | number | boolean>;
}
export interface TraceSpanResult {
  spanId: string;
  name: string;
  parentSpanId: string | null;
  depth: number;
  status: "open" | "ok" | "error";
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  attributes: Record<string, string | number | boolean>;
}
export function traceSpan(spec: TraceSpanSpec): TraceSpanResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `traceSpan spec ${JSON.stringify(spec)} is invalid — write traceSpan({ op: "start", name }) then traceSpan({ op: "end", spanId })`,
    );
  }
  return trapAndRefreshBoundLocals("traceSpan", withTrapSite(toJsonValue(spec, "traceSpan arg"), captureTrapSite())) as TraceSpanResult;
}

// ------------------------------------------------------------ feedback
/**
 * Feedback trap (PM sequence 2026-12-23c slice 6): a human
 * rating/comment journaled against a run output, as one
 * durable host-owned trap. `feedback({ output, prompt?,
 * minRating?, maxRating? })` parks held named
 * (`feedback-parked` journaled with the output hash + char
 * count + rating scale; the raw output never enters a
 * feedback event) until a human answers with
 * `agentts feedback give <runId> --rating N [--comment C]
 * [--by NAME]` — validated host-side against the declared
 * scale (default 1-5) before anything queues, so a wrong
 * rating refuses named and the run stays held. The answer
 * resumes the trap with `{ feedbackId, rating, comment, by,
 * outputHash, minRating, maxRating }`, journaled
 * `feedback-recorded` against the output hash. Feedback is
 * queryable after the fact: `agentts feedback list <runId>
 * [--json]` reads pending + recorded feedback from the run
 * journal. Bad scale, empty/oversize output or prompt,
 * secret-named or unknown fields, a queued garbage answer,
 * and direct-trap garbage refuse named `FeedbackRefusal`
 * and nothing is recorded. Caps, all named refusals: output
 * 32768 chars, prompt 1024, comment 4096, by-name 64, scale
 * integers 0 <= min < max <= 100. Host-owned: mock
 * included, identical checks.
 */
export interface FeedbackSpec {
  output: string;
  prompt?: string;
  minRating?: number;
  maxRating?: number;
}
export interface FeedbackResult {
  feedbackId: string;
  rating: number;
  comment: string;
  by: string;
  outputHash: string;
  minRating: number;
  maxRating: number;
}
export function feedback(spec: FeedbackSpec): FeedbackResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `feedback spec ${JSON.stringify(spec)} is invalid — write feedback({ output, prompt?, minRating?, maxRating? })`,
    );
  }
  return trapAndRefreshBoundLocals("feedback", withTrapSite(toJsonValue(spec, "feedback arg"), captureTrapSite())) as FeedbackResult;
}

// ------------------------------------------------------------ agent-plan
/**
 * Plan trap (PM sequence 2026-12-23c slice 7): a durable
 * agent plan with step states, updates journaled, as one
 * host-owned trap. `agentPlan({ op: "create", name?,
 * planId?, steps: [{ id, title, status? }] })` creates the
 * plan journaled `plan-created`; `agentPlan({ op: "update",
 * planId?, stepId, status, note? })` moves one step
 * journaled `plan-updated` (from -> to + note); `agentPlan({
 * op: "get", planId? })` reads the current state back.
 * Every op returns `{ planId, name, steps: [{ id, title,
 * status, note? }], counts, complete }`. Step statuses are
 * pending | in_progress | done | blocked | skipped; done
 * and skipped are terminal. Plan state is derived from the
 * run journal, so a plan survives SIGKILL exactly: create +
 * update, kill the driver, and the restarted drive gets the
 * same step states and keeps updating, each event journaled
 * once (a replayed create/update returns the journaled
 * state, nothing twice). Without `planId` update/get mean
 * the latest created plan; without one on create the host
 * mints a deterministic id from the trap. Duplicate planId
 * or step id, unknown plan/step, terminal or same-status
 * update, bad op/status, op-mismatched fields, secret-named
 * or unknown fields (top or step), oversize input, and
 * direct-trap garbage refuse named `PlanRefusal` and
 * nothing changes. Caps, all named refusals: 128 steps (id
 * 64 chars, title 512), name/planId 128 chars, note 1024.
 * Host-owned: mock included, identical checks.
 */
export type AgentPlanStepStatus = "pending" | "in_progress" | "done" | "blocked" | "skipped";
export interface AgentPlanStep {
  id: string;
  title: string;
  status?: AgentPlanStepStatus;
}
export interface AgentPlanSpec {
  op: "create" | "update" | "get";
  name?: string;
  planId?: string;
  steps?: AgentPlanStep[];
  stepId?: string;
  status?: AgentPlanStepStatus;
  note?: string;
}
export interface AgentPlanResultStep {
  id: string;
  title: string;
  status: AgentPlanStepStatus;
  note?: string;
}
export interface AgentPlanCounts {
  pending: number;
  in_progress: number;
  done: number;
  blocked: number;
  skipped: number;
  total: number;
}
export interface AgentPlanResult {
  planId: string;
  name: string | null;
  steps: AgentPlanResultStep[];
  counts: AgentPlanCounts;
  complete: boolean;
}
export function agentPlan(spec: AgentPlanSpec): AgentPlanResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `agentPlan spec ${JSON.stringify(spec)} is invalid — write agentPlan({ op: "create", steps: [{ id, title }] })`,
    );
  }
  return trapAndRefreshBoundLocals("agentPlan", withTrapSite(toJsonValue(spec, "agentPlan arg"), captureTrapSite())) as AgentPlanResult;
}


// --------------------------------------------------------------- retrieval
/**
 * Retrieval trap (PM sequence 2026-12-23d slice 1): durable
 * document retrieval via an operator-registered retriever
 * command per namespace (`agentts retriever add NAME --cmd
 * CMD`), as one host-owned trap. `retrieve({ retriever,
 * query, topK?, minScore?, cache?, timeoutMs? })` runs the
 * registered command host-side with `{query, topK,
 * minScore?}` JSON on stdin; stdout JSON `{hits: [{id,
 * score, text, title?, source?}]}` is the result. Hits are
 * journaled `retrieval-done` with source ids + scores (the
 * query journals as a hash, hit text never journals);
 * `cache: true` serves a cross-run cache hit named
 * `cacheHit` without re-running the command. The result is
 * stored per trap, so a SIGKILLed drive resumes with the
 * same hits and the command runs exactly once. Unknown
 * retriever, bad query/topK/minScore, secret-named or
 * unknown fields, and direct-trap garbage refuse named
 * `RetrievalRefusal`, nothing run; a failing/garbage/
 * timed-out command throws `RetrievalFailed` named.
 * Caps: query 4096 chars, topK 1-20 (default 5), hit text
 * 8192 chars, timeoutMs 1-600000 (default 60000).
 * Host-owned: mock included, identical checks.
 */
export interface RetrievalHit {
  id: string;
  score: number;
  text: string;
  title?: string;
  source?: string;
}
export interface RetrieveSpec {
  retriever: string;
  query: string;
  topK?: number;
  minScore?: number;
  cache?: boolean;
  timeoutMs?: number;
}
export interface RetrieveResult {
  retriever: string;
  query: string;
  hits: RetrievalHit[];
  cacheHit: boolean;
  attempts: number;
}
export function retrieve(spec: RetrieveSpec): RetrieveResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `retrieve spec ${JSON.stringify(spec)} is invalid — write retrieve({ retriever, query, topK? })`,
    );
  }
  return trapAndRefreshBoundLocals("retrieve", withTrapSite(toJsonValue(spec, "retrieve arg"), captureTrapSite())) as RetrieveResult;
}


// ------------------------------------------------------------ memory-recall
/**
 * Memory-recall trap (PM sequence 2026-12-23d slice 2):
 * an agent remembers facts and recalls prior runs'
 * memories by query, namespace-scoped, provenance
 * journaled, as one host-owned trap. `memoryRecall({
 * op: "remember", key?, text, tags? })` stores a memory
 * in the namespace store journaled `memory-remembered`
 * (text hash + chars, never the text); `memoryRecall({
 * op: "recall", query, topK?, minScore? })` ranks stored
 * memories by deterministic token-overlap score and
 * returns hits with provenance `{memoryId, key, text,
 * tags, score, runId, createdAt}`, journaled
 * `memory-recalled` with hit ids + source run ids +
 * scores. Memories are namespace-scoped: another
 * namespace recalls nothing and lists nothing
 * (`agentts memory list [--json]`). A replayed remember
 * stores nothing twice and a replayed recall returns the
 * journaled hits, so SIGKILL cross-shift is exactly-once.
 * Duplicate key, bad op, empty text/query, bad tags/topK,
 * op-mismatched fields, secret-named or unknown fields,
 * and direct-trap garbage refuse named `MemoryRefusal`,
 * nothing stored. Caps: text 8192 chars, query 4096, key
 * 128, 16 tags of 64 chars, topK 1-20 (default 5), 4096
 * memories per namespace. Host-owned: mock identical.
 */
export interface MemoryRecallSpec {
  op: "remember" | "recall";
  key?: string;
  text?: string;
  tags?: string[];
  query?: string;
  topK?: number;
  minScore?: number;
}
export interface MemoryHit {
  memoryId: string;
  key: string | null;
  text: string;
  tags: string[];
  score: number;
  runId: string;
  createdAt: string;
}
export interface MemoryRecallResult {
  op: "remember" | "recall";
  memoryId?: string;
  key?: string | null;
  tags?: string[];
  query?: string;
  hits?: MemoryHit[];
}
export function memoryRecall(spec: MemoryRecallSpec): MemoryRecallResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `memoryRecall spec ${JSON.stringify(spec)} is invalid — write memoryRecall({ op: "remember", text }) or memoryRecall({ op: "recall", query })`,
    );
  }
  return trapAndRefreshBoundLocals("memoryRecall", withTrapSite(toJsonValue(spec, "memoryRecall arg"), captureTrapSite())) as MemoryRecallResult;
}


// ------------------------------------------------------------ budget-alert
/**
 * Budget-alert trap (PM sequence 2026-12-23d slice 3):
 * cost/token budget thresholds journal alerts and park
 * named at the hard cap, as one host-owned trap.
 * `budgetAlert({ name?, costUsd?, tokens?, warnUsd?,
 * capUsd?, warnTokens?, capTokens? })` reports cumulative
 * spend for a named budget (default "default") against
 * declared warn/cap thresholds. Crossing a warn threshold
 * journals `budget-alert` once per threshold and returns
 * status "warn"; reaching a hard cap journals
 * `budget-parked` and parks held until an operator raises
 * the cap with `agentts budget-alert give <runId>
 * --raise-usd N | --raise-tokens N [--by NAME]` (validated
 * against the parked spend before anything queues — a
 * raise that does not clear the cap and the spend refuses
 * named, run stays held), then resumes status "raised"
 * journaled `budget-raised`. Otherwise status "ok". Every
 * check journals `budget-checked`; alerts/parks/raises
 * are queryable with `agentts budget-alert list <runId>
 * [--json]`. Spend is cumulative and monotonic per budget
 * name, and declared thresholds cannot drift mid-run (a
 * self-raise is refused named — only the operator verb
 * raises). No cap, warn without/with cap inverted,
 * negative spend, decreasing spend, threshold drift,
 * secret-named or unknown fields, queued garbage answer,
 * and direct-trap garbage refuse named `BudgetRefusal`,
 * nothing journaled. Result: `{name, status, costUsd,
 * tokens, capUsd, capTokens, alerts}` (caps null when
 * undeclared, alerts = thresholds crossed by this call).
 * Host-owned: mock included, identical checks.
 */
export interface BudgetAlertSpec {
  name?: string;
  costUsd?: number;
  tokens?: number;
  warnUsd?: number;
  capUsd?: number;
  warnTokens?: number;
  capTokens?: number;
}
export interface BudgetAlertResult {
  name: string;
  status: "ok" | "warn" | "raised";
  costUsd: number;
  tokens: number;
  capUsd: number | null;
  capTokens: number | null;
  alerts: string[];
}
export function budgetAlert(spec: BudgetAlertSpec): BudgetAlertResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `budgetAlert spec ${JSON.stringify(spec)} is invalid — write budgetAlert({ costUsd, capUsd, warnUsd? })`,
    );
  }
  return trapAndRefreshBoundLocals("budgetAlert", withTrapSite(toJsonValue(spec, "budgetAlert arg"), captureTrapSite())) as BudgetAlertResult;
}


// --------------------------------------------------------------- checkpoint
/**
 * Checkpoint trap (PM sequence 2026-12-23d slice 4): a
 * named durable checkpoint of agent state, restore/fork
 * from checkpoint, as one host-owned trap. `checkpoint({
 * op: "save", name, state })` stores the JSON state
 * namespace-scoped journaled `checkpoint-saved` (state
 * hash + bytes, never the state); `checkpoint({ op:
 * "restore", name })` returns the exact stored state
 * journaled `checkpoint-restored` with provenance;
 * `checkpoint({ op: "fork", name, as })` copies a
 * checkpoint under a new name journaled
 * `checkpoint-forked`, returning the state with
 * `forkedFrom` provenance. Checkpoints survive SIGKILL
 * and cross runs within the namespace; another namespace
 * restores nothing (`agentts checkpoint list [--json]`
 * lists this namespace's). A replayed save/fork stores
 * nothing twice and a replayed restore journals nothing
 * twice, so cross-shift is exactly-once. Duplicate name,
 * unknown checkpoint, bad op/name, op-mismatched fields,
 * secret-named keys anywhere in state, oversize state,
 * secret-named or unknown fields, and direct-trap garbage
 * refuse named `CheckpointRefusal`, nothing stored. Caps:
 * name 64 chars, state 256KB canonical JSON. Host-owned:
 * mock included, identical checks.
 */
export interface CheckpointSpec {
  op: "save" | "restore" | "fork";
  name: string;
  state?: JsonValue;
  as?: string;
}
export interface CheckpointResult {
  op: "save" | "restore" | "fork";
  name: string;
  state: JsonValue;
  stateHash: string;
  savedByRunId: string;
  createdAt: string;
  forkedFrom: string | null;
}
export function checkpoint(spec: CheckpointSpec): CheckpointResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `checkpoint spec ${JSON.stringify(spec)} is invalid — write checkpoint({ op: "save", name, state }) or checkpoint({ op: "restore", name })`,
    );
  }
  return trapAndRefreshBoundLocals("checkpoint", withTrapSite(toJsonValue(spec, "checkpoint arg"), captureTrapSite())) as CheckpointResult;
}


// --------------------------------------------------------------- delegation
/**
 * Delegation trap (PM sequence 2026-12-23d slice 5):
 * delegate a subtask to a named agent role, result
 * journaled, timeout named, as one host-owned trap.
 * Roles are operator-registered per namespace (`agentts
 * role add NAME --cmd CMD`); `delegate({ role, task,
 * context?, timeoutMs? })` runs the role command
 * host-side with `{task, context?}` JSON on stdin;
 * stdout JSON `{result}` is the subtask result, returned
 * as `{role, task, result, wallMs}`. The handoff
 * journals `delegation-begin` (task/context hashes) and
 * `delegation-return` (result hash + wall time) — task,
 * context, and result payloads never journal. The result
 * is stored per trap, so a SIGKILLed drive resumes with
 * the same result and the role runs exactly once. A role
 * exceeding `timeoutMs` (default 60000, 1-600000) is
 * killed and throws `DelegationTimeout` named; a
 * failing/garbage role throws `DelegationFailed` named,
 * both journaled `delegation-failed`. Unknown role, bad
 * task/context/timeout, secret-named keys in context,
 * secret-named or unknown fields, and direct-trap
 * garbage refuse named `DelegationRefusal`, nothing run.
 * Caps: task 4096 chars, context/result 256KB canonical
 * JSON. Host-owned: mock included, identical checks.
 */
export interface DelegateSpec {
  role: string;
  task: string;
  context?: JsonObject;
  timeoutMs?: number;
}
export interface DelegateResult {
  role: string;
  task: string;
  result: JsonValue;
  wallMs: number;
}
export function delegate(spec: DelegateSpec): DelegateResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `delegate spec ${JSON.stringify(spec)} is invalid — write delegate({ role, task, context? })`,
    );
  }
  return trapAndRefreshBoundLocals("delegate", withTrapSite(toJsonValue(spec, "delegate arg"), captureTrapSite())) as DelegateResult;
}


// -------------------------------------------------------------- observation
/**
 * Observation trap (PM sequence 2026-12-23d slice 6):
 * record a structured observation (metric/event)
 * queryable in the timeline, as one host-owned trap.
 * `observe({ name, kind: "metric", value, unit?,
 * attributes? })` records a metric; `observe({ name,
 * kind: "event", message, value?, attributes? })`
 * records an event. Each observation journals
 * `observation-recorded` with its fields and returns
 * `{observationId, name, kind, value, unit, message,
 * attributes}`; observations render in the run timeline
 * in plain words and query after the fact with
 * `agentts observe list <runId> [--name NAME] [--json]`.
 * A replayed observation journals nothing twice, so
 * SIGKILL cross-shift is exactly-once. Metric without a
 * finite value, event without a message, bad kind/name/
 * unit, non-scalar or secret-named attributes,
 * secret-named or unknown fields, and direct-trap
 * garbage refuse named `ObservationRefusal`, nothing
 * recorded. Caps: name 128 chars, message 1024, unit 32,
 * 32 attributes (key 64, string value 256). Host-owned:
 * mock included, identical checks.
 */
export interface ObserveSpec {
  name: string;
  kind: "metric" | "event";
  value?: number;
  unit?: string;
  message?: string;
  attributes?: Record<string, string | number | boolean>;
}
export interface ObserveResult {
  observationId: string;
  name: string;
  kind: "metric" | "event";
  value: number | null;
  unit: string | null;
  message: string | null;
  attributes: Record<string, string | number | boolean>;
}
export function observe(spec: ObserveSpec): ObserveResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `observe spec ${JSON.stringify(spec)} is invalid — write observe({ name, kind: "metric", value }) or observe({ name, kind: "event", message })`,
    );
  }
  return trapAndRefreshBoundLocals("observe", withTrapSite(toJsonValue(spec, "observe arg"), captureTrapSite())) as ObserveResult;
}


// ------------------------------------------------------------- retry-policy
/**
 * Retry-policy trap (PM sequence 2026-12-23d slice 7):
 * declarative retry with backoff/jitter budget journaled
 * per attempt, as one host-owned trap. The workflow
 * consults the policy after each attempt:
 * `retryPolicy({ name?, attempt, maxAttempts,
 * baseBackoffMs?, jitterMs?, maxTotalDelayMs?, outcome:
 * "failed" | "succeeded", error? })` returns `{name,
 * attempt, maxAttempts, retry, delayMs, attemptsLeft,
 * exhausted, reason}`. On a failed attempt with attempts
 * left the host sleeps the declared delay — exponential
 * backoff `baseBackoffMs * 2^(attempt-1)` (capped
 * 60000ms) plus deterministic jitter in `[0, jitterMs]`
 * derived from the trap, so replay computes the same
 * delay — and returns `retry: true`; the workflow loops.
 * Attempts are bounded named: at `maxAttempts` or when
 * the cumulative delay would exceed `maxTotalDelayMs`
 * the result is `retry: false, exhausted: true` with
 * reason "max-attempts" / "delay-budget", journaled
 * `retry-exhausted`; every attempt journals
 * `retry-attempt` with outcome/delay/reason (queryable:
 * `agentts retry list <runId> [--json]`). The declared
 * policy is fixed per name per run and attempts must
 * arrive in sequence 1,2,3… — drift, repeats, skips,
 * attempt beyond maxAttempts, bad bounds/outcome,
 * secret-named or unknown fields, and direct-trap
 * garbage refuse named `RetryRefusal`, nothing journaled.
 * A replayed attempt returns its journaled decision
 * without re-sleeping, so SIGKILL cross-shift is
 * exactly-once. Caps: maxAttempts 1-10, baseBackoffMs/
 * jitterMs 0-60000, error 512 chars. Host-owned: mock
 * included, identical checks.
 */
export interface RetryPolicySpec {
  name?: string;
  attempt: number;
  maxAttempts: number;
  baseBackoffMs?: number;
  jitterMs?: number;
  maxTotalDelayMs?: number;
  outcome: "failed" | "succeeded";
  error?: string;
}
export interface RetryPolicyResult {
  name: string;
  attempt: number;
  maxAttempts: number;
  retry: boolean;
  delayMs: number;
  attemptsLeft: number;
  exhausted: boolean;
  reason: "succeeded" | "retry" | "max-attempts" | "delay-budget";
}
export function retryPolicy(spec: RetryPolicySpec): RetryPolicyResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `retryPolicy spec ${JSON.stringify(spec)} is invalid — write retryPolicy({ attempt, maxAttempts, outcome })`,
    );
  }
  return trapAndRefreshBoundLocals("retryPolicy", withTrapSite(toJsonValue(spec, "retryPolicy arg"), captureTrapSite())) as RetryPolicyResult;
}

// ---------------------------------------------------------- circuit-breaker
/**
 * Circuit-breaker trap (PM sequence 2026-12-23e slice 1):
 * durable per-key breaker (closed/open/half-open) as one
 * host-owned trap. The workflow consults/reports:
 * `circuitBreaker({ key?, failureThreshold, cooldownMs,
 * outcome: "check" | "failed" | "succeeded", error? })`
 * returns `{key, state, allowed, failures,
 * failureThreshold, cooldownMs, retryAfterMs, reason}`.
 * Closed: "check" is allowed, "succeeded" resets the
 * consecutive-failure count, "failed" increments it and
 * at `failureThreshold` the breaker opens (journaled
 * `circuit-opened` with the cooldown). Open: every call
 * before the cooldown elapses refuses named
 * `CircuitOpen` (journaled `circuit-refused` with
 * retryAfterMs); after it, the next call half-opens
 * (journaled `circuit-half-open`) and admits one probe —
 * a second "check" while the probe is in flight refuses
 * named probe-in-flight. Probe "succeeded" closes
 * (journaled `circuit-closed`, failures reset); probe
 * "failed" re-opens for a fresh cooldown. Every accepted
 * call journals `circuit-call` (queryable:
 * `agentts circuit list <runId> [--key KEY] [--json]`).
 * The declared threshold/cooldown are fixed per key per
 * run — drift, bad bounds/outcome, error on a non-failed
 * outcome, secret-named or unknown fields, and
 * direct-trap garbage refuse named `CircuitRefusal`,
 * nothing journaled. A replayed call returns (or
 * re-throws) its journaled decision, so SIGKILL
 * cross-shift state is exact, exactly-once. Caps:
 * failureThreshold 1-100, cooldownMs 0-3600000, error
 * 512 chars. Host-owned: mock included, identical checks.
 */
export interface CircuitBreakerSpec {
  key?: string;
  failureThreshold: number;
  cooldownMs: number;
  outcome: "check" | "failed" | "succeeded";
  error?: string;
}
export interface CircuitBreakerResult {
  key: string;
  state: "closed" | "open" | "half-open";
  allowed: boolean;
  failures: number;
  failureThreshold: number;
  cooldownMs: number;
  retryAfterMs: number;
  reason: "closed" | "failure-recorded" | "opened" |
    "half-open-probe" | "probe-succeeded" | "probe-failed" |
    "success-recorded";
}
export function circuitBreaker(spec: CircuitBreakerSpec): CircuitBreakerResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `circuitBreaker spec ${JSON.stringify(spec)} is invalid — write circuitBreaker({ failureThreshold, cooldownMs, outcome })`,
    );
  }
  return trapAndRefreshBoundLocals("circuitBreaker", withTrapSite(toJsonValue(spec, "circuitBreaker arg"), captureTrapSite())) as CircuitBreakerResult;
}

// ----------------------------------------------------------- fallback-chain
/**
 * Fallback-chain trap (PM sequence 2026-12-23e slice 2):
 * ordered named fallbacks attempted durably, as one
 * host-owned trap. The workflow tries each candidate in
 * the declared order and reports its outcome:
 * `fallbackChain({ name?, chain, candidate, outcome:
 * "failed" | "succeeded", error? })` returns `{name,
 * chain, candidate, index, attempts, won, exhausted,
 * next, reason}`. A "failed" candidate journals
 * `fallback-attempt` with its error and returns
 * `next` naming the following candidate for the workflow
 * to try; the first "succeeded" candidate wins
 * (`won: true`, journaled `fallback-won`) and no later
 * candidate is attempted; the last candidate failing is
 * exhaustion named (`exhausted: true`, reason
 * "exhausted", journaled `fallback-exhausted`). The
 * declared chain is fixed per name per run and candidates
 * must arrive in declared order — drift, skips, repeats,
 * a candidate outside the chain, a call after the chain
 * settled (won/exhausted), duplicate/empty/oversized
 * chain, bad outcome, error on a succeeded outcome,
 * secret-named name/candidate/field, unknown fields, and
 * direct-trap garbage refuse named `FallbackRefusal`,
 * nothing journaled. Every attempt is queryable:
 * `agentts fallback list <runId> [--name NAME] [--json]`.
 * A replayed attempt returns its journaled decision, so
 * SIGKILL cross-shift is exactly-once per attempt. Caps:
 * chain 1-16 distinct candidates, error 512 chars.
 * Host-owned: mock included, identical checks.
 */
export interface FallbackChainSpec {
  name?: string;
  chain: string[];
  candidate: string;
  outcome: "failed" | "succeeded";
  error?: string;
}
export interface FallbackChainResult {
  name: string;
  chain: string[];
  candidate: string;
  index: number;
  attempts: number;
  won: boolean;
  exhausted: boolean;
  next: string | null;
  reason: "succeeded" | "fallback" | "exhausted";
}
export function fallbackChain(spec: FallbackChainSpec): FallbackChainResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `fallbackChain spec ${JSON.stringify(spec)} is invalid — write fallbackChain({ chain, candidate, outcome })`,
    );
  }
  return trapAndRefreshBoundLocals("fallbackChain", withTrapSite(toJsonValue(spec, "fallbackChain arg"), captureTrapSite())) as FallbackChainResult;
}

// ----------------------------------------------------------- consensus-vote
/**
 * Consensus-vote trap (PM sequence 2026-12-23e slice 3):
 * N named voters, a quorum threshold, votes journaled, as
 * one host-owned trap. Each voter casts once, in any
 * order: `consensusVote({ name?, voters, quorum, voter,
 * vote: "approve" | "reject", reason? })` returns `{name,
 * voters, quorum, voter, vote, cast, approvals,
 * rejections, remaining, decided, passed, parked,
 * reason}`. Every vote journals `consensus-vote` with the
 * running tally. Approvals reaching quorum pass at once
 * (`decided: true, passed: true`, reason "quorum",
 * journaled `consensus-decided`) and no later voter votes;
 * once rejections make quorum unreachable the vote parks
 * named (`parked: true`, reason "tie" when approvals equal
 * rejections, else "no-quorum", journaled
 * `consensus-parked`) for a human or a fresh round under a
 * new name. The voter list and quorum are fixed per name
 * per run — drift, a repeat vote, a voter outside the
 * list, a call after the vote settled (passed/parked),
 * duplicate/empty/oversized voters, quorum outside
 * 1..voters, bad vote, oversized reason, secret-named
 * name/voter/field, unknown fields, and direct-trap
 * garbage refuse named `ConsensusRefusal`, nothing
 * journaled. Every vote is queryable: `agentts consensus
 * list <runId> [--name NAME] [--json]`. A replayed vote
 * returns its journaled decision, so SIGKILL cross-shift
 * is exactly-once per vote. Caps: voters 1-16 distinct,
 * reason 512 chars. Host-owned: mock included, identical
 * checks.
 */
export interface ConsensusVoteSpec {
  name?: string;
  voters: string[];
  quorum: number;
  voter: string;
  vote: "approve" | "reject";
  reason?: string;
}
export interface ConsensusVoteResult {
  name: string;
  voters: string[];
  quorum: number;
  voter: string;
  vote: "approve" | "reject";
  cast: number;
  approvals: number;
  rejections: number;
  remaining: number;
  decided: boolean;
  passed: boolean;
  parked: boolean;
  reason: "voting" | "quorum" | "tie" | "no-quorum";
}
export function consensusVote(spec: ConsensusVoteSpec): ConsensusVoteResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `consensusVote spec ${JSON.stringify(spec)} is invalid — write consensusVote({ voters, quorum, voter, vote })`,
    );
  }
  return trapAndRefreshBoundLocals("consensusVote", withTrapSite(toJsonValue(spec, "consensusVote arg"), captureTrapSite())) as ConsensusVoteResult;
}

// -------------------------------------------------------------- reflection
/**
 * Reflection trap (PM sequence 2026-12-23e slice 4):
 * bounded self-critique rounds, journaled, as one
 * host-owned trap. Each round is declared in exact
 * sequence: `reflection({ name?, maxRounds, round,
 * verdict: "accept" | "revise", critique?, score? })`
 * returns `{name, maxRounds, round, verdict, critique,
 * score, roundsUsed, remaining, stopped, accepted,
 * exhausted, reason, nextRound}`. Every round journals
 * `reflection-round` with its critique/score. "revise"
 * requires a critique and continues while rounds remain
 * (`reason: "continue"`, `nextRound` names the next
 * round); "accept" stops at once (`stopped: true,
 * accepted: true`, reason "accepted", journaled
 * `reflection-accepted`) and no later round runs; a
 * "revise" on the last allowed round stops named
 * (`exhausted: true`, reason "max-rounds", journaled
 * `reflection-exhausted`) for a human or a fresh loop
 * under a new name. maxRounds is fixed per name per run
 * and rounds are exact sequence 1..maxRounds — drift, a
 * repeat/skip/out-of-bound round, a call after the loop
 * stopped, maxRounds outside 1..16, bad verdict, a
 * revise without critique, oversized critique, score
 * outside integer 0..100, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse named
 * `ReflectionRefusal`, nothing journaled. Every round is
 * queryable: `agentts reflection list <runId>
 * [--name NAME] [--json]`. A replayed round returns its
 * journaled result, so SIGKILL cross-shift keeps the
 * bound exact, exactly once per round. Caps: maxRounds
 * 1-16, critique 1024 chars. Host-owned: mock included,
 * identical checks.
 */
export interface ReflectionSpec {
  name?: string;
  maxRounds: number;
  round: number;
  verdict: "accept" | "revise";
  critique?: string;
  score?: number;
}
export interface ReflectionResult {
  name: string;
  maxRounds: number;
  round: number;
  verdict: "accept" | "revise";
  critique: string | null;
  score: number | null;
  roundsUsed: number;
  remaining: number;
  stopped: boolean;
  accepted: boolean;
  exhausted: boolean;
  reason: "continue" | "accepted" | "max-rounds";
  nextRound: number | null;
}
export function reflection(spec: ReflectionSpec): ReflectionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `reflection spec ${JSON.stringify(spec)} is invalid — write reflection({ maxRounds, round, verdict })`,
    );
  }
  return trapAndRefreshBoundLocals("reflection", withTrapSite(toJsonValue(spec, "reflection arg"), captureTrapSite())) as ReflectionResult;
}

// -------------------------------------------------------------- file-watch
/**
 * File-watch trap (PM sequence 2026-12-23e slice 5):
 * wait for a named file to change, host-owned and
 * journaled. `fileWatch({ name?, path, timeoutMs,
 * pollMs?, expectedHash?, baselineHash? })` returns
 * `{name, path, changed, timedOut, reason, exists,
 * hash, previousHash, size, timeoutMs, pollMs, polls,
 * waitedMs}`. With `expectedHash` (sha256 hex) it waits
 * until the file exists with exactly that hash (reason
 * "hash-matched"); with `baselineHash` it waits until
 * the hash differs from that baseline (appearance,
 * edit, or deletion); with neither it captures the
 * initial state and waits for any change from it.
 * The wait is bounded by `timeoutMs` (0 = one check):
 * expiry returns named (`timedOut: true`, reason
 * "timeout", journaled `file-watch-timeout`), never a
 * hang. Polling sleeps `pollMs` between checks (no
 * busy-spin; `polls` is journaled). Start journals
 * `file-watch-started` with the initial hash and the
 * deadline, so a SIGKILL mid-wait resumes the SAME
 * bound on replay — a change made while the driver
 * was dead is seen, the terminal event journals
 * exactly once, and a replayed terminal returns its
 * journaled result. Queryable: `agentts file-watch
 * list <runId> [--name NAME] [--json]`. Bad path,
 * directory/non-file, oversized file, timeout/poll
 * out of range, malformed hash, both hashes,
 * secret-named name/field/path, unknown fields, spec
 * drift on replay, and direct-trap garbage refuse
 * named `FileWatchRefusal`, nothing journaled (a
 * refusal after start journals no terminal). Caps:
 * timeoutMs 0-60000, pollMs 10-5000, path 1024 chars,
 * file 16 MiB. Host-owned: mock included, identical.
 */
export interface FileWatchSpec {
  name?: string;
  path: string;
  timeoutMs: number;
  pollMs?: number;
  expectedHash?: string;
  baselineHash?: string;
}
export interface FileWatchResult {
  name: string;
  path: string;
  changed: boolean;
  timedOut: boolean;
  reason: "changed" | "hash-matched" | "timeout";
  exists: boolean;
  hash: string | null;
  previousHash: string | null;
  size: number | null;
  timeoutMs: number;
  pollMs: number;
  polls: number;
  waitedMs: number;
}
export function fileWatch(spec: FileWatchSpec): FileWatchResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `fileWatch spec ${JSON.stringify(spec)} is invalid — write fileWatch({ path, timeoutMs })`,
    );
  }
  return trapAndRefreshBoundLocals("fileWatch", withTrapSite(toJsonValue(spec, "fileWatch arg"), captureTrapSite())) as FileWatchResult;
}

// ---------------------------------------------------------- dependency-wait
/**
 * Dependency-wait trap (PM sequence 2026-12-23e slice 6):
 * wait on named run/artifact states, host-owned and
 * journaled. `dependencyWait({ name?, dependencies,
 * timeoutMs, pollMs? })` waits until EVERY dependency
 * is satisfied: `{kind:"run", runId, state?}` (state
 * default "done"; one of queued/running/held/done/
 * failed/cancelled) is satisfied when that run — in
 * this namespace; another namespace's run reads as
 * missing, never confirmed — reaches the named state,
 * and `{kind:"artifact", artifact, version?}` when
 * the named artifact exists at version >= `version`
 * (default 1). A missing run/artifact is waited on (it
 * may be submitted/published later), never an instant
 * refusal. A run reaching a terminal state (done/
 * failed/cancelled) other than the named one can
 * never satisfy, so the wait returns named failed
 * (`failed: true`, reason "failed") at once. The wait
 * is bounded by `timeoutMs` (0 = one check): expiry
 * returns named (`timedOut: true`, reason "timeout"),
 * never a hang. Polling sleeps `pollMs` between
 * checks (no busy-spin; `polls` is journaled). Start
 * journals `dependency-wait-started` with the
 * dependencies and deadline, so a SIGKILL mid-wait
 * resumes the SAME bound on replay — dependencies
 * satisfied while the driver was dead are seen, the
 * terminal event (`dependency-wait-satisfied` /
 * `-failed` / `-timeout`) journals exactly once, and
 * a replayed terminal returns its journaled result.
 * Result: `{name, satisfied, failed, timedOut,
 * reason, dependencies: [{kind, id, desired, state,
 * satisfied, failed, version, hash}], timeoutMs,
 * pollMs, polls, waitedMs}` (artifact state is
 * present/missing with its latest version+hash; run
 * state is its queue state or missing). Queryable:
 * `agentts dependency-wait list <runId> [--name NAME]
 * [--json]`. Empty/oversized/duplicate dependencies,
 * self-dependency, bad kind/runId/state/artifact/
 * version, timeout/poll out of range, secret-named
 * name/field/dependency, unknown fields, spec drift
 * on replay, corrupt artifact, and direct-trap
 * garbage refuse named `DependencyWaitRefusal`,
 * nothing journaled (a refusal after start journals
 * no terminal). Caps: 32 dependencies, timeoutMs
 * 0-60000, pollMs 10-5000, version 1-1000000.
 * Host-owned: mock included, identical.
 */
export type DependencyWaitDependency =
  | { kind: "run"; runId: string; state?: "queued" | "running" | "held" | "done" | "failed" | "cancelled" }
  | { kind: "artifact"; artifact: string; version?: number };
export interface DependencyWaitSpec {
  name?: string;
  dependencies: DependencyWaitDependency[];
  timeoutMs: number;
  pollMs?: number;
}
export interface DependencyWaitDependencyState {
  kind: "run" | "artifact";
  id: string;
  desired: string;
  state: string;
  satisfied: boolean;
  failed: boolean;
  version: number | null;
  hash: string | null;
}
export interface DependencyWaitResult {
  name: string;
  satisfied: boolean;
  failed: boolean;
  timedOut: boolean;
  reason: "satisfied" | "failed" | "timeout";
  dependencies: DependencyWaitDependencyState[];
  timeoutMs: number;
  pollMs: number;
  polls: number;
  waitedMs: number;
}
export function dependencyWait(spec: DependencyWaitSpec): DependencyWaitResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `dependencyWait spec ${JSON.stringify(spec)} is invalid — write dependencyWait({ dependencies, timeoutMs })`,
    );
  }
  return trapAndRefreshBoundLocals("dependencyWait", withTrapSite(toJsonValue(spec, "dependencyWait arg"), captureTrapSite())) as DependencyWaitResult;
}

// ---------------------------------------------------------------- lineage
/**
 * Lineage trap (PM sequence 2026-12-23e slice 7):
 * record input->output provenance edges, host-owned
 * and journaled. `lineage({ name?, inputs, output,
 * query? })` records one provenance edge per input
 * (`input -> output`: the output was derived from
 * each input) in the named graph (default "default";
 * journal-derived per name per run, so edges
 * accumulate across calls and a SIGKILL replay
 * returns the stored result, edges recorded exactly
 * once). `inputs: []` registers `output` as a source
 * node / queries without recording. Re-recording an
 * existing edge is idempotent (`recorded` lists only
 * the newly added edges). The result is the query:
 * `{name, inputs, output, recorded, edges, nodes,
 * query, ancestors, descendants, edgeCount,
 * nodeCount}` where `edges`/`nodes` are the whole
 * named graph and `ancestors`/`descendants` are the
 * transitive provenance of `query` (default
 * `output`; ancestors = everything it derives from,
 * descendants = everything derived from it), sorted.
 * A cycle is refused named: an input equal to the
 * output (self-loop), or an edge that would close a
 * loop (`output` already an ancestor of an input),
 * refuses the WHOLE call atomically — no edge from
 * that call journals. Queryable outside the run:
 * `agentts lineage list <runId> [--name NAME]
 * [--node NODE] [--json]` (with `--node`, the node's
 * ancestors/descendants in the recorded graph; an
 * unknown node refuses named). Node names match the
 * artifact-name shape. Oversized/duplicate inputs,
 * bad node/query names, unknown query node,
 * secret-named name/field/node, unknown fields, and
 * direct-trap garbage refuse named
 * `LineageRefusal`, nothing journaled. Caps: 32
 * inputs per call, 512 edges and 512 nodes per named
 * graph, node names at most 128 chars. Host-owned:
 * mock included, identical.
 */
export interface LineageSpec {
  name?: string;
  inputs: string[];
  output: string;
  query?: string;
}
export interface LineageEdge {
  from: string;
  to: string;
}
export interface LineageResult {
  name: string;
  inputs: string[];
  output: string;
  recorded: LineageEdge[];
  edges: LineageEdge[];
  nodes: string[];
  query: string;
  ancestors: string[];
  descendants: string[];
  edgeCount: number;
  nodeCount: number;
}
export function lineage(spec: LineageSpec): LineageResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `lineage spec ${JSON.stringify(spec)} is invalid — write lineage({ inputs, output })`,
    );
  }
  return trapAndRefreshBoundLocals("lineage", withTrapSite(toJsonValue(spec, "lineage arg"), captureTrapSite())) as LineageResult;
}

// ------------------------------------------------------------------- lease
/**
 * Lease trap (PM sequence 2026-12-23f slice 1):
 * durable named lease, host-owned and journaled.
 * `lease({ name?, holder, action, ttlMs? })` with
 * action "acquire" | "renew" | "release" | "status"
 * on the named lease (default "default";
 * journal-derived per name per run, so holder/expiry
 * survive SIGKILL and a replay returns the stored
 * result, the transition journaled exactly once).
 * Acquire takes a free or EXPIRED lease (an expired
 * lease is reclaimable, `reclaimedFrom` names the
 * previous holder) for `ttlMs` (default 60000,
 * 50..3600000); acquiring a lease another holder
 * holds unexpired refuses named. Renew/release only
 * by the current unexpired holder — a non-holder, an
 * expired lease, or no lease refuses named. Status
 * never journals a transition of its own beyond its
 * result record and reports held/expired/free.
 * Result: `{name, holder, action, status, ttlMs,
 * acquiredAtMs, expiresAtMs, previousHolder,
 * reclaimedFrom}` (times epoch ms; nulls when free).
 * Queryable outside the run: `agentts lease list
 * <runId> [--name NAME] [--json]`. Bad holder/action,
 * ttlMs out of range, secret-named name/field/holder,
 * unknown fields, and direct-trap garbage refuse
 * named `LeaseRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface LeaseSpec {
  name?: string;
  holder: string;
  action: "acquire" | "renew" | "release" | "status";
  ttlMs?: number;
}
export interface LeaseResult {
  name: string;
  holder: string | null;
  action: "acquire" | "renew" | "release" | "status";
  status: "held" | "released" | "expired" | "free";
  ttlMs: number | null;
  acquiredAtMs: number | null;
  expiresAtMs: number | null;
  previousHolder: string | null;
  reclaimedFrom: string | null;
}
export function lease(spec: LeaseSpec): LeaseResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `lease spec ${JSON.stringify(spec)} is invalid — write lease({ holder, action })`,
    );
  }
  return trapAndRefreshBoundLocals("lease", withTrapSite(toJsonValue(spec, "lease arg"), captureTrapSite())) as LeaseResult;
}

// ----------------------------------------------------------------- barrier
/**
 * Barrier trap (PM sequence 2026-12-23f slice 2):
 * named parties arrive durably, host-owned and
 * journaled. `barrier({ name?, parties, party,
 * quorum?, timeoutMs? })` records `party`'s arrival
 * at the named barrier (default "default";
 * journal-derived per name per run, so arrivals
 * survive SIGKILL and a replay returns the stored
 * result, each arrival journaled exactly once).
 * `parties` is the declared party list (fixed per
 * name per run; drift refuses named) and `quorum`
 * defaults to all parties. The barrier RELEASES
 * only when distinct arrivals reach quorum
 * (`released: true`, `barrier-released` journaled);
 * before that `status: "waiting"` names who is still
 * missing. A duplicate arrival is idempotent
 * (`duplicate: true`, distinct count unchanged). A
 * late party arriving after release passes through
 * released. `timeoutMs` (50..3600000) sets a
 * deadline from the first arrival: an arrival after
 * the deadline with quorum unreached settles the
 * barrier `status: "timeout"` (`barrier-timeout`
 * journaled, named in the result — no party is
 * released). Result: `{name, parties, party,
 * quorum, arrived, missing, duplicate, released,
 * timedOut, status, deadlineMs}`. Queryable outside
 * the run: `agentts barrier list <runId> [--name
 * NAME] [--json]`. Undeclared party, duplicate/
 * oversized parties, bad quorum/timeout, spec drift,
 * secret-named name/field/party, unknown fields, and
 * direct-trap garbage refuse named
 * `BarrierRefusal`, nothing journaled. Caps: 32
 * parties. Host-owned: mock included, identical.
 */
export interface BarrierSpec {
  name?: string;
  parties: string[];
  party: string;
  quorum?: number;
  timeoutMs?: number;
}
export interface BarrierResult {
  name: string;
  parties: string[];
  party: string;
  quorum: number;
  arrived: string[];
  missing: string[];
  duplicate: boolean;
  released: boolean;
  timedOut: boolean;
  status: "waiting" | "released" | "timeout";
  deadlineMs: number | null;
}
export function barrier(spec: BarrierSpec): BarrierResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `barrier spec ${JSON.stringify(spec)} is invalid — write barrier({ parties, party })`,
    );
  }
  return trapAndRefreshBoundLocals("barrier", withTrapSite(toJsonValue(spec, "barrier arg"), captureTrapSite())) as BarrierResult;
}

// ----------------------------------------------------------- priorityQueue
/**
 * Priority-queue trap (PM sequence 2026-12-23f
 * slice 3): durable priority queue, host-owned and
 * journaled. `priorityQueue({ name?, op, item?,
 * priority?, payload?, deliveryId?,
 * maxDeliveries? })` on the named queue (default
 * "default"; journal-derived per name per run, so
 * pending/inflight/dead state survives SIGKILL and
 * a replay returns the stored result, each op
 * journaled exactly once).
 * - op "enqueue": `item` (artifact-name shape) at
 *   integer `priority` (default 0, -1000..1000,
 *   higher dequeues first) with JSON `payload`
 *   (default null, at most 16KB, no secret-named
 *   keys) and `maxDeliveries` (default 3, 1..10).
 *   Enqueueing an item already pending/inflight
 *   refuses named.
 * - op "dequeue": the highest-priority pending
 *   item, FIFO within a priority, becomes inflight
 *   with `deliveryId` "<item>#<attempt>" and its
 *   attempt count; an empty queue returns
 *   `status: "empty"`, item null.
 * - op "ack": settle the inflight `deliveryId`.
 * - op "nack": return the inflight `deliveryId` to
 *   pending for redelivery, unless its attempts
 *   reached `maxDeliveries` — then it dead-letters
 *   (`status: "dead"`, named in `dead`).
 * - op "status": report without changing anything.
 * Ack/nack of an unknown or non-inflight delivery
 * refuses named. Result: `{name, op, status, item,
 * priority, payload, deliveryId, attempts, pending,
 * inflight, dead}` where pending lists item ids in
 * dequeue order. Queryable outside the run:
 * `agentts priority-queue list <runId> [--name
 * NAME] [--json]`. Bad op/item/priority/
 * maxDeliveries, oversized/secret payload,
 * secret-named name/field/item, unknown fields, and
 * direct-trap garbage refuse named
 * `PriorityQueueRefusal`, nothing journaled. Cap:
 * 256 live+dead items per queue. Host-owned: mock
 * included, identical.
 */
export interface PriorityQueueSpec {
  name?: string;
  op: "enqueue" | "dequeue" | "ack" | "nack" | "status";
  item?: string;
  priority?: number;
  payload?: JsonValue | null;
  deliveryId?: string;
  maxDeliveries?: number;
}
export interface PriorityQueueResult {
  name: string;
  op: "enqueue" | "dequeue" | "ack" | "nack" | "status";
  status: "enqueued" | "dequeued" | "acked" | "nacked" | "dead" | "empty" | "status";
  item: string | null;
  priority: number | null;
  payload: JsonValue | null;
  deliveryId: string | null;
  attempts: number;
  pending: string[];
  inflight: string[];
  dead: string[];
}
export function priorityQueue(spec: PriorityQueueSpec): PriorityQueueResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `priorityQueue spec ${JSON.stringify(spec)} is invalid — write priorityQueue({ op })`,
    );
  }
  return trapAndRefreshBoundLocals("priorityQueue", withTrapSite(toJsonValue(spec, "priorityQueue arg"), captureTrapSite())) as PriorityQueueResult;
}

// ---------------------------------------------------------------- sampling
/**
 * Sampling trap (PM sequence 2026-12-23f slice 4):
 * deterministic seeded sampling, host-owned and
 * journaled. `sampling({ name?, seed, items,
 * count })` draws `count` items without replacement
 * from `items` using the named algorithm
 * "sha256-mulberry32-fisher-yates-v1": the PRNG is
 * seeded from sha256(seed + canonical items), so
 * the same seed + items + count always yields the
 * same sample — across calls, names, adapters, and
 * SIGKILL replay (the stored result returns, the
 * sample journaled exactly once per call). `seed`
 * is a string of 1..128 chars, `items` 1..256
 * distinct artifact-shaped names, `count` an
 * integer 0..items.length. Result: `{name, seed,
 * items, count, sample, algorithm, sampleHash}`
 * where sampleHash is sha256 of the canonical
 * sample. Queryable outside the run: `agentts
 * sampling list <runId> [--name NAME] [--json]`.
 * Duplicate/empty/oversized items, count out of
 * range, bad seed, secret-named name/field/item,
 * unknown fields, and direct-trap garbage refuse
 * named `SamplingRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface SamplingSpec {
  name?: string;
  seed: string;
  items: string[];
  count: number;
}
export interface SamplingResult {
  name: string;
  seed: string;
  items: string[];
  count: number;
  sample: string[];
  algorithm: string;
  sampleHash: string;
}
export function sampling(spec: SamplingSpec): SamplingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `sampling spec ${JSON.stringify(spec)} is invalid — write sampling({ seed, items, count })`,
    );
  }
  return trapAndRefreshBoundLocals("sampling", withTrapSite(toJsonValue(spec, "sampling arg"), captureTrapSite())) as SamplingResult;
}

// -------------------------------------------------------------------- diff
/**
 * Diff trap (PM sequence 2026-12-23f slice 5):
 * structured diff of two JSON values, host-owned
 * and journaled. `diff({ name?, before, after,
 * maxChanges? })` computes the exact change list:
 * objects recurse over sorted keys, arrays compare
 * index-wise, a type change (or scalar change) is
 * one "changed" entry, a key/index present on one
 * side only is "added"/"removed" with the whole
 * subtree as its value. Paths are `$.a.b` /
 * `$.arr[0]` (root `$`). Result: `{name, changes:
 * [{path, kind, before, after}], added, removed,
 * changed, total, identical}` where the absent side
 * of an added/removed change is null. Journaled
 * `diff-computed` per name per run; a SIGKILL
 * replay returns the stored result, diff computed
 * exactly once. Oversized refuses named: either
 * input over 64KB canonical JSON, or more changes
 * than `maxChanges` (default 256, 1..256) — the
 * whole call refuses, nothing journaled. Secret-
 * named keys anywhere in before/after refuse.
 * Queryable outside the run: `agentts diff list
 * <runId> [--name NAME] [--json]`. Bad maxChanges,
 * secret-named name/field/key, unknown fields, and
 * direct-trap garbage refuse named `DiffRefusal`.
 * Host-owned: mock included, identical.
 */
export interface DiffSpec {
  name?: string;
  before: JsonValue | null;
  after: JsonValue | null;
  maxChanges?: number;
}
export interface DiffChange {
  path: string;
  kind: "added" | "removed" | "changed";
  before: JsonValue | null;
  after: JsonValue | null;
}
export interface DiffResult {
  name: string;
  changes: DiffChange[];
  added: number;
  removed: number;
  changed: number;
  total: number;
  identical: boolean;
}
export function diff(spec: DiffSpec): DiffResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `diff spec ${JSON.stringify(spec)} is invalid — write diff({ before, after })`,
    );
  }
  return trapAndRefreshBoundLocals("diff", withTrapSite(toJsonValue(spec, "diff arg"), captureTrapSite())) as DiffResult;
}

// --------------------------------------------------------------- assertion
/**
 * Assertion trap (PM sequence 2026-12-23f slice 6):
 * invariant assertion, host-owned and journaled.
 * `assertion({ name?, condition, message?,
 * detail? })`: when `condition` is true the pass
 * journals `assertion-passed` and the run
 * continues; when false the failure PARKS the run
 * held (`assertion-parked` journaled with the
 * message) until an operator decides:
 * `agentts assertion override <runId> [--by NAME]
 * [--reason TEXT]` resumes it (result
 * `status: "overridden"`, by/reason journaled
 * `assertion-overridden`), or `agentts assertion
 * fail <runId> [--by NAME] [--reason TEXT]` settles
 * it — the trap throws named `AssertionFailure`
 * (`assertion-failed` journaled; a replay throws the
 * same failure, never re-parks). A pass/override
 * replay after SIGKILL returns the stored result
 * exactly once. Result: `{name, condition, passed,
 * status, message, overridden, by, reason}`.
 * Queryable outside the run: `agentts assertion
 * list <runId> [--name NAME] [--json]`.
 * Non-boolean condition, oversized message/detail,
 * secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named
 * `AssertionRefusal`, nothing journaled. Caps:
 * message 512 chars, detail 1024. Host-owned: mock
 * included, identical.
 */
export interface AssertionSpec {
  name?: string;
  condition: boolean;
  message?: string;
  detail?: string;
}
export interface AssertionResult {
  name: string;
  condition: boolean;
  passed: boolean;
  status: "passed" | "overridden";
  message: string;
  overridden: boolean;
  by: string | null;
  reason: string | null;
}
export function assertion(spec: AssertionSpec): AssertionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `assertion spec ${JSON.stringify(spec)} is invalid — write assertion({ condition })`,
    );
  }
  return trapAndRefreshBoundLocals("assertion", withTrapSite(toJsonValue(spec, "assertion arg"), captureTrapSite())) as AssertionResult;
}

// ----------------------------------------------------------------- routing
/**
 * Routing trap (PM sequence 2026-12-23f slice 7):
 * deterministic rule-based routing, host-owned and
 * journaled. `routing({ name?, input, rules,
 * defaultTarget? })` evaluates `rules` in order
 * against the JSON object `input` and routes to the
 * first matching rule's `target`. A rule is
 * `{target, field, op, value?}`: `field` is a
 * dotted path into input (`user.tier`), `op` one of
 * "equals" | "notEquals" | "contains" (string
 * substring or array membership) | "gt" | "gte" |
 * "lt" | "lte" (numbers) | "exists" (no value). A
 * missing field matches only "exists" = false
 * semantics: it never matches equals/contains/
 * comparisons, and "notEquals" requires the field
 * present and unequal. With no rule matching,
 * `defaultTarget` routes with
 * `matchedRuleIndex: -1, reason: "default"`;
 * without one the call refuses named no-match,
 * nothing journaled. The decision journals
 * `routing-routed` (target, matched rule, input
 * hash — never the input itself) per name per run;
 * a SIGKILL replay returns the stored result,
 * routed exactly once. Result: `{name, target,
 * matchedRuleIndex, reason, ruleCount, inputHash}`.
 * Queryable outside the run: `agentts routing list
 * <runId> [--name NAME] [--json]`. Empty/oversized
 * rules, bad target/field/op, oversized input,
 * secret-named key in input, secret-named
 * name/field/target, unknown fields, and
 * direct-trap garbage refuse named
 * `RoutingRefusal`. Caps: 32 rules, input 16KB.
 * Host-owned: mock included, identical.
 */
export interface RoutingRule {
  target: string;
  field: string;
  op: "equals" | "notEquals" | "contains" | "gt" | "gte" | "lt" | "lte" | "exists";
  value?: JsonValue | null;
}
export interface RoutingSpec {
  name?: string;
  input: JsonObject;
  rules: RoutingRule[];
  defaultTarget?: string;
}
export interface RoutingResult {
  name: string;
  target: string;
  matchedRuleIndex: number;
  reason: "rule" | "default";
  ruleCount: number;
  inputHash: string;
}
export function routing(spec: RoutingSpec): RoutingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `routing spec ${JSON.stringify(spec)} is invalid — write routing({ input, rules })`,
    );
  }
  return trapAndRefreshBoundLocals("routing", withTrapSite(toJsonValue(spec, "routing arg"), captureTrapSite())) as RoutingResult;
}

// ---------------------------------------------------------- deduplication
/**
 * Deduplication trap (PM sequence 2026-12-23g slice 1):
 * durable named seen-set, host-owned and journaled.
 * `deduplication({ name?, item, window? })` passes
 * the first occurrence of `item` per name per run
 * and suppresses repeats named `duplicate: true`.
 * The seen-set is bounded: only the last `window`
 * distinct items (default 256, cap 1024, fixed per
 * name — drift refuses) are remembered, oldest
 * evicted first, so an evicted item passes again as
 * new (the evicted item is named in the result).
 * State is journal-derived (`deduplication-seen` /
 * `deduplication-duplicate`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, item, duplicate,
 * window, seenCount, duplicateCount, totalCount,
 * evicted, firstSeenIndex}`. Queryable outside the
 * run: `agentts deduplication list <runId>
 * [--name NAME] [--json]`. Bad item/window, window
 * drift, secret-named name/field/item, unknown
 * fields, and direct-trap garbage refuse named
 * `DeduplicationRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface DeduplicationSpec {
  name?: string;
  item: string;
  window?: number;
}
export interface DeduplicationResult {
  name: string;
  item: string;
  duplicate: boolean;
  window: number;
  seenCount: number;
  duplicateCount: number;
  totalCount: number;
  evicted: string | null;
  firstSeenIndex: number;
}
export function deduplication(spec: DeduplicationSpec): DeduplicationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `deduplication spec ${JSON.stringify(spec)} is invalid — write deduplication({ item })`,
    );
  }
  return trapAndRefreshBoundLocals("deduplication", withTrapSite(toJsonValue(spec, "deduplication arg"), captureTrapSite())) as DeduplicationResult;
}

// --------------------------------------------------------------- batching
/**
 * Batching trap (PM sequence 2026-12-23g slice 2):
 * durable named batch accumulation, host-owned and
 * journaled. `batching({ name?, op, item?, size?,
 * maxAgeMs? })` with op "add" | "flush" | "status":
 * the first add declares `size` (1..256) and
 * optionally `maxAgeMs` (50..3600000), fixed per
 * name per run (drift refuses). Adds accumulate
 * pending items; reaching `size` flushes the batch
 * exactly once (`flushReason: "size"`); an add
 * landing after the oldest pending item aged past
 * `maxAgeMs` flushes the pending batch first
 * (`flushReason: "age"`, `partial` named) then
 * adds; op "flush" flushes pending partial named
 * (`flushReason: "manual"`), an empty flush refuses
 * named; op "status" reports pending without
 * flushing. State is journal-derived
 * (`batching-added` / `batching-flushed` /
 * `batching-status`), exact across SIGKILL replay,
 * which returns the stored result exactly once per
 * call — a flush never journals twice. Result:
 * `{name, op, item, size, maxAgeMs, pending,
 * pendingCount, flushed, batch, batchIndex,
 * flushReason, partial, flushCount}`. Queryable
 * outside the run: `agentts batching list <runId>
 * [--name NAME] [--json]`. Bad op/item/size/
 * maxAgeMs, threshold drift, item/thresholds on
 * flush/status, secret-named name/field/item,
 * unknown fields, and direct-trap garbage refuse
 * named `BatchingRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface BatchingSpec {
  name?: string;
  op: "add" | "flush" | "status";
  item?: string;
  size?: number;
  maxAgeMs?: number;
}
export interface BatchingResult {
  name: string;
  op: "add" | "flush" | "status";
  item: string | null;
  size: number | null;
  maxAgeMs: number | null;
  pending: string[];
  pendingCount: number;
  flushed: boolean;
  batch: string[] | null;
  batchIndex: number | null;
  flushReason: "size" | "age" | "manual" | null;
  partial: boolean;
  flushCount: number;
}
export function batching(spec: BatchingSpec): BatchingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `batching spec ${JSON.stringify(spec)} is invalid — write batching({ op: "add", item, size })`,
    );
  }
  return trapAndRefreshBoundLocals("batching", withTrapSite(toJsonValue(spec, "batching arg"), captureTrapSite())) as BatchingResult;
}

// ------------------------------------------------------------ aggregation
/**
 * Aggregation trap (PM sequence 2026-12-23g slice 3):
 * deterministic aggregates over named numeric
 * items, host-owned and journaled.
 * `aggregation({ name?, items })` where each item
 * is `{name, value}` (1..256 distinct names, finite
 * values, |value| <= 1e15) computes sum, count,
 * min, max, and avg exactly in item order; ties for
 * min/max keep the first item (`minItem`/`maxItem`
 * named). The journal record `aggregation-computed`
 * carries the aggregates, item names, and
 * `itemsHash` (sha256 of the canonical items —
 * never the raw item list) per name per run; a
 * SIGKILL replay returns the stored result exactly
 * once. Result: `{name, count, sum, min, max, avg,
 * minItem, maxItem, itemsHash}`. Queryable outside
 * the run: `agentts aggregation list <runId>
 * [--name NAME] [--json]`. Empty/duplicate/
 * oversized items, non-numeric or oversized values,
 * secret-named name/field/item, unknown fields,
 * and direct-trap garbage refuse named
 * `AggregationRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface AggregationItem {
  name: string;
  value: number;
}
export interface AggregationSpec {
  name?: string;
  items: AggregationItem[];
}
export interface AggregationResult {
  name: string;
  count: number;
  sum: number;
  min: number;
  max: number;
  avg: number;
  minItem: string;
  maxItem: string;
  itemsHash: string;
}
export function aggregation(spec: AggregationSpec): AggregationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `aggregation spec ${JSON.stringify(spec)} is invalid — write aggregation({ items })`,
    );
  }
  return trapAndRefreshBoundLocals("aggregation", withTrapSite(toJsonValue(spec, "aggregation arg"), captureTrapSite())) as AggregationResult;
}

// ---------------------------------------------------------------- ranking
/**
 * Ranking trap (PM sequence 2026-12-23g slice 4):
 * deterministic score ranking, host-owned and
 * journaled. `ranking({ name?, items, limit?,
 * order? })` where each item is `{name, score}`
 * (1..256 distinct names, finite scores,
 * |score| <= 1e15) sorts by score (`order` "desc"
 * default, or "asc") with a stable tie-break:
 * equal scores keep input order (named
 * `tieBreak: "input-order"`) and share a
 * competition rank (1, 2, 2, 4). `limit` (1..item
 * count) truncates the ranked list after ranking.
 * The journal record `ranking-ranked` carries the
 * ranked list, order, limit, and `rankingHash` per
 * name per run; a SIGKILL replay returns the
 * stored result exactly once. Result: `{name,
 * ranked: [{name, score, rank}], count, limit,
 * order, tieBreak, rankingHash}`. Queryable
 * outside the run: `agentts ranking list <runId>
 * [--name NAME] [--json]`. Empty/duplicate/
 * oversized items, bad or oversized scores, bad
 * limit/order, secret-named name/field/item,
 * unknown fields, and direct-trap garbage refuse
 * named `RankingRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface RankingItem {
  name: string;
  score: number;
}
export interface RankingSpec {
  name?: string;
  items: RankingItem[];
  limit?: number;
  order?: "desc" | "asc";
}
export interface RankedItem {
  name: string;
  score: number;
  rank: number;
}
export interface RankingResult {
  name: string;
  ranked: RankedItem[];
  count: number;
  limit: number;
  order: "desc" | "asc";
  tieBreak: string;
  rankingHash: string;
}
export function ranking(spec: RankingSpec): RankingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `ranking spec ${JSON.stringify(spec)} is invalid — write ranking({ items })`,
    );
  }
  return trapAndRefreshBoundLocals("ranking", withTrapSite(toJsonValue(spec, "ranking arg"), captureTrapSite())) as RankingResult;
}

// ------------------------------------------------------------------- join
/**
 * Join trap (PM sequence 2026-12-23g slice 5):
 * durable named left/right arrivals joined on key,
 * host-owned and journaled. `joinPairs({ name?, side,
 * key?, item? })` with side "left" | "right" |
 * "close" | "status": a left/right arrival records
 * `item` under `key` for that side; when both
 * sides have arrived on a key the pair emits
 * exactly once (`matched: true`, `partnerItem`,
 * `leftItem`, `rightItem` named, `join-joined`
 * journaled). Side "close" ends the join and names
 * the unmatched left/right keys; side "status"
 * reports pending keys. Duplicate arrival on a
 * side+key, arrival on an already-joined key,
 * arrival after close, and a second close refuse
 * named. State is journal-derived (`join-arrived`
 * / `join-joined` / `join-closed` / `join-status`),
 * exact across SIGKILL replay, which returns the
 * stored result exactly once per call — a pair
 * never joins twice. Cap: 256 keys per side.
 * Result: `{name, side, key, item, matched,
 * partnerItem, leftItem, rightItem, pendingLeft,
 * pendingRight, unmatchedLeft, unmatchedRight,
 * closed, matchedCount}`. Queryable outside the
 * run: `agentts join list <runId> [--name NAME]
 * [--json]`. Bad side/key/item, key/item on
 * close/status, secret-named name/field/key/item,
 * unknown fields, and direct-trap garbage refuse
 * named `JoinRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface JoinPairsSpec {
  name?: string;
  side: "left" | "right" | "close" | "status";
  key?: string;
  item?: string;
}
export interface JoinPairsResult {
  name: string;
  side: "left" | "right" | "close" | "status";
  key: string | null;
  item: string | null;
  matched: boolean;
  partnerItem: string | null;
  leftItem: string | null;
  rightItem: string | null;
  pendingLeft: string[];
  pendingRight: string[];
  unmatchedLeft: string[];
  unmatchedRight: string[];
  closed: boolean;
  matchedCount: number;
}
export function joinPairs(spec: JoinPairsSpec): JoinPairsResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `joinPairs spec ${JSON.stringify(spec)} is invalid — write joinPairs({ side: "left", key, item })`,
    );
  }
  return trapAndRefreshBoundLocals("joinPairs", withTrapSite(toJsonValue(spec, "joinPairs arg"), captureTrapSite())) as JoinPairsResult;
}

// --------------------------------------------------------- window-counter
/**
 * Window-counter trap (PM sequence 2026-12-23g
 * slice 6): durable named window counts with
 * expiry, host-owned and journaled.
 * `windowCounter({ name?, op?, limit, windowMs,
 * mode?, amount? })` with op "hit" (default) |
 * "status", mode "fixed" (default) | "sliding",
 * limit 1..10000, windowMs 50..3600000, amount
 * 1..limit (default 1). Config is fixed per name
 * per run (drift refuses). Fixed mode anchors the
 * window at the first hit after expiry — a hit at
 * or after `resetsAtMs` opens a new window.
 * Sliding mode counts hits with `atMs > now -
 * windowMs` — a hit exactly at the boundary is
 * expired. Time is the run's host clock: virtual
 * mode jumps on sleep/cron, real mode starts at
 * wall time and sleep actually waits. A hit that would exceed `limit` returns
 * `allowed: false, reason: "over-limit"` named,
 * journaled `window-counter-refused`, count
 * unchanged; allowed hits journal
 * `window-counter-hit`. State is journal-derived,
 * exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result:
 * `{name, op, mode, limit, windowMs, amount, count,
 * remaining, allowed, reason, windowStartMs,
 * resetsAtMs}`. Queryable outside the run:
 * `agentts window-counter list <runId> [--name
 * NAME] [--json]`. Bad op/mode/limit/windowMs/
 * amount, config drift, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `WindowCounterRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface WindowCounterSpec {
  name?: string;
  op?: "hit" | "status";
  limit: number;
  windowMs: number;
  mode?: "fixed" | "sliding";
  amount?: number;
}
export interface WindowCounterResult {
  name: string;
  op: "hit" | "status";
  mode: "fixed" | "sliding";
  limit: number;
  windowMs: number;
  amount: number;
  count: number;
  remaining: number;
  allowed: boolean;
  reason: "hit" | "over-limit" | "status";
  windowStartMs: number | null;
  resetsAtMs: number | null;
}
export function windowCounter(spec: WindowCounterSpec): WindowCounterResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `windowCounter spec ${JSON.stringify(spec)} is invalid — write windowCounter({ limit, windowMs })`,
    );
  }
  return trapAndRefreshBoundLocals("windowCounter", withTrapSite(toJsonValue(spec, "windowCounter arg"), captureTrapSite())) as WindowCounterResult;
}

// -------------------------------------------------------------- semaphore
/**
 * Semaphore trap (PM sequence 2026-12-23g slice 7):
 * durable named permits, host-owned and journaled.
 * `semaphore({ name?, holder, action, permits? })`
 * with action "acquire" | "release" | "status":
 * the first acquire declares `permits` (1..64,
 * fixed per name per run — drift refuses).
 * Acquire takes a permit when one is available;
 * over-acquire with all permits held refuses named
 * (holders named), duplicate acquire by a holder
 * refuses named, release by a non-holder refuses
 * named. State is journal-derived
 * (`semaphore-acquired` / `semaphore-released` /
 * `semaphore-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, holder, action,
 * permits, holders, available, status}`. Queryable
 * outside the run: `agentts semaphore list <runId>
 * [--name NAME] [--json]`. Bad holder/action/
 * permits, permits drift, permits on release/
 * status, secret-named name/field/holder, unknown
 * fields, and direct-trap garbage refuse named
 * `SemaphoreRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface SemaphoreSpec {
  name?: string;
  holder: string;
  action: "acquire" | "release" | "status";
  permits?: number;
}
export interface SemaphoreResult {
  name: string;
  holder: string;
  action: "acquire" | "release" | "status";
  permits: number | null;
  holders: string[];
  available: number | null;
  status: "available" | "full" | "released" | "undeclared";
}
export function semaphore(spec: SemaphoreSpec): SemaphoreResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `semaphore spec ${JSON.stringify(spec)} is invalid — write semaphore({ holder, action: "acquire", permits })`,
    );
  }
  return trapAndRefreshBoundLocals("semaphore", withTrapSite(toJsonValue(spec, "semaphore arg"), captureTrapSite())) as SemaphoreResult;
}


// ------------------------------------------------------------------ cache
/**
 * Cache trap (PM sequence 2026-12-23h slice 1):
 * durable named entries, host-owned and journaled.
 * `cache({ name?, key, op, value?, ttlMs?,
 * version? })` with op "set" | "get" |
 * "invalidate" | "status": set stores `value`
 * (JSON, secret-named keys refused) under key with
 * optional `ttlMs` (1..86400000) and `version`
 * (positive int; a version at or below the stored
 * one refuses named stale, omitted auto-increments).
 * Get returns hit with the value, miss when absent,
 * expired (value withheld, version named) at or
 * past the TTL boundary. Invalidate is exact:
 * invalidating an absent key refuses named. State
 * is journal-derived (`cache-set` / `cache-hit` /
 * `cache-miss` / `cache-expired` /
 * `cache-invalidated` / `cache-status`), exact
 * across SIGKILL replay, which returns the stored
 * result exactly once per call. Result: `{name,
 * key, op, status, value, version, expiresAt,
 * ttlMs}`. Queryable outside the run: `agentts
 * cache list <runId> [--name NAME] [--json]`. Bad
 * key/op/ttl/version, stale version, set without
 * value, value/ttl/version on get/invalidate/
 * status, secret-named name/key/field/value,
 * unknown fields, and direct-trap garbage refuse
 * named `CacheRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface CacheSpec {
  name?: string;
  key: string;
  op: "set" | "get" | "invalidate" | "status";
  value?: JsonValue;
  ttlMs?: number;
  version?: number;
}
export interface CacheResult {
  name: string;
  key: string;
  op: "set" | "get" | "invalidate" | "status";
  status: "stored" | "hit" | "miss" | "expired" | "invalidated" | "fresh" | "missing";
  value: JsonValue;
  version: number | null;
  expiresAt: number | null;
  ttlMs: number | null;
}
export function cache(spec: CacheSpec): CacheResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `cache spec ${JSON.stringify(spec)} is invalid — write cache({ key, op: "set", value })`,
    );
  }
  return trapAndRefreshBoundLocals("cache", withTrapSite(toJsonValue(spec, "cache arg"), captureTrapSite())) as CacheResult;
}


// ------------------------------------------------------------- pagination
/**
 * Pagination trap (PM sequence 2026-12-23h slice 2):
 * durable named cursor over ordered items,
 * host-owned and journaled. `paginate({ name?, op,
 * items?, pageSize?, cursor? })` with op "open" |
 * "next" | "status": open declares `items`
 * (strings, at most 1000) and `pageSize` (1..100)
 * fixed per name per run and returns the first
 * page plus an opaque cursor; next requires that
 * cursor and returns each page exactly once until
 * exhausted. A tampered cursor (checksum mismatch)
 * refuses named, a gap cursor (offset not the
 * journaled offset — skipping or replaying a page)
 * refuses named, re-open, next before open, and
 * next when exhausted refuse named. State is
 * journal-derived (`pagination-opened` /
 * `pagination-page` / `pagination-status`), exact
 * across SIGKILL replay, which returns the stored
 * result exactly once per call. Result: `{name, op,
 * status, page, offset, nextOffset, total,
 * pageSize, cursor, done}`. Queryable outside the
 * run: `agentts pagination list <runId> [--name
 * NAME] [--json]`. Bad op/items/pageSize/cursor,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `PaginationRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface PaginateSpec {
  name?: string;
  op: "open" | "next" | "status";
  items?: string[];
  pageSize?: number;
  cursor?: string;
}
export interface PaginateResult {
  name: string;
  op: "open" | "next" | "status";
  status: "paging" | "exhausted" | "unopened";
  page: string[];
  offset: number;
  nextOffset: number;
  total: number | null;
  pageSize: number | null;
  cursor: string | null;
  done: boolean;
}
export function paginate(spec: PaginateSpec): PaginateResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `paginate spec ${JSON.stringify(spec)} is invalid — write paginate({ op: "open", items, pageSize })`,
    );
  }
  return trapAndRefreshBoundLocals("paginate", withTrapSite(toJsonValue(spec, "paginate arg"), captureTrapSite())) as PaginateResult;
}


// --------------------------------------------------------------- debounce
/**
 * Debounce trap (PM sequence 2026-12-23h slice 3):
 * durable named burst coalescing, host-owned and
 * journaled. `debounce({ name?, op, value?,
 * quietMs?, maxWaitMs?, force? })` with op "push" |
 * "flush" | "status": the first push declares
 * `quietMs` and `maxWaitMs` (maxWaitMs >= quietMs,
 * fixed per name per run — drift refuses) and
 * pushes coalesce into a burst due at the earlier
 * of last-push+quietMs and first-push+maxWaitMs.
 * Flush before due refuses named unless `force`;
 * flush with nothing pending refuses named; a push
 * arriving at or past due auto-flushes the prior
 * burst first (named in `flushedValues`). Each
 * flush is journaled exactly once with its reason
 * (quiet / max-wait / forced). State is
 * journal-derived (`debounce-pushed` /
 * `debounce-flushed` / `debounce-status`), exact
 * across SIGKILL replay, which returns the stored
 * result exactly once per call. Result: `{name, op,
 * status, burst, pending, values, flushedValues,
 * flushDueAt, quietMs, maxWaitMs, reason}`.
 * Queryable outside the run: `agentts debounce list
 * <runId> [--name NAME] [--json]`. Bad
 * op/value/bounds, config drift, early/empty flush,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `DebounceRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface DebounceSpec {
  name?: string;
  op: "push" | "flush" | "status";
  value?: string;
  quietMs?: number;
  maxWaitMs?: number;
  force?: boolean;
}
export interface DebounceResult {
  name: string;
  op: "push" | "flush" | "status";
  status: "pending" | "flushed" | "idle";
  burst: number;
  pending: number;
  values: string[];
  flushedValues: string[];
  flushDueAt: number | null;
  quietMs: number | null;
  maxWaitMs: number | null;
  reason: "quiet" | "max-wait" | "forced" | null;
}
export function debounce(spec: DebounceSpec): DebounceResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `debounce spec ${JSON.stringify(spec)} is invalid — write debounce({ op: "push", value, quietMs, maxWaitMs })`,
    );
  }
  return trapAndRefreshBoundLocals("debounce", withTrapSite(toJsonValue(spec, "debounce arg"), captureTrapSite())) as DebounceResult;
}


// ---------------------------------------------------------------- fencing
/**
 * Fencing trap (PM sequence 2026-12-23h slice 4):
 * monotonic fencing tokens for a named resource,
 * host-owned and journaled. `fencing({ name?,
 * holder, op, token?, value? })` with op "acquire"
 * | "write" | "release" | "status": acquire issues
 * the next monotonic token and supersedes any prior
 * holder; write and release must carry the current
 * holder and token — a stale holder (lower token)
 * refuses named with the current token and holder,
 * a future token and a non-holder refuse named.
 * Release frees the resource but the token counter
 * never goes back. State is journal-derived
 * (`fencing-acquired` / `fencing-written` /
 * `fencing-released` / `fencing-status`), exact
 * across SIGKILL replay, which returns the stored
 * result exactly once per call. Result: `{name,
 * holder, op, status, token, currentHolder,
 * value}`. Queryable outside the run: `agentts
 * fencing list <runId> [--name NAME] [--json]`. Bad
 * holder/op/token/value, fields on the wrong op,
 * secret-named name/holder/field, unknown fields,
 * and direct-trap garbage refuse named
 * `FencingRefusal`, nothing journaled. Host-owned:
 * mock included, identical.
 */
export interface FencingSpec {
  name?: string;
  holder: string;
  op: "acquire" | "write" | "release" | "status";
  token?: number;
  value?: string;
}
export interface FencingResult {
  name: string;
  holder: string;
  op: "acquire" | "write" | "release" | "status";
  status: "acquired" | "written" | "released" | "held" | "free";
  token: number | null;
  currentHolder: string | null;
  value: string | null;
}
export function fencing(spec: FencingSpec): FencingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `fencing spec ${JSON.stringify(spec)} is invalid — write fencing({ holder, op: "acquire" })`,
    );
  }
  return trapAndRefreshBoundLocals("fencing", withTrapSite(toJsonValue(spec, "fencing arg"), captureTrapSite())) as FencingResult;
}


// ----------------------------------------------------------------- outbox
/**
 * Outbox trap (PM sequence 2026-12-23h slice 5):
 * durable named outbox, host-owned and journaled.
 * `outbox({ name?, op, id?, payload? })` with op
 * "publish" | "ack" | "pending" | "status":
 * publish records id+payload exactly once —
 * re-publishing an unacked id with the same payload
 * is named already-published, with a different
 * payload refuses named conflict, and an acked id
 * is never republished (refused named). Pending
 * redelivers every unacked id+payload in publish
 * order; ack of an unknown or already-acked id
 * refuses named. State is journal-derived
 * (`outbox-published` / `outbox-acked` /
 * `outbox-pending` / `outbox-duplicate` /
 * `outbox-status`), exact across SIGKILL replay,
 * which returns the stored result exactly once per
 * call. Result: `{name, op, id, status, payload,
 * pendingIds, pendingPayloads, published, acked,
 * pending}`. Queryable outside the run: `agentts
 * outbox list <runId> [--name NAME] [--json]`. Bad
 * id/op/payload, fields on the wrong op,
 * secret-named name/id/field, unknown fields, and
 * direct-trap garbage refuse named `OutboxRefusal`,
 * nothing journaled. Host-owned: mock included,
 * identical.
 */
export interface OutboxSpec {
  name?: string;
  op: "publish" | "ack" | "pending" | "status";
  id?: string;
  payload?: string;
}
export interface OutboxResult {
  name: string;
  op: "publish" | "ack" | "pending" | "status";
  id: string | null;
  status: "published" | "already-published" | "acked" | "pending" | "status";
  payload: string | null;
  pendingIds: string[];
  pendingPayloads: string[];
  published: number;
  acked: number;
  pending: number;
}
export function outbox(spec: OutboxSpec): OutboxResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `outbox spec ${JSON.stringify(spec)} is invalid — write outbox({ op: "publish", id, payload })`,
    );
  }
  return trapAndRefreshBoundLocals("outbox", withTrapSite(toJsonValue(spec, "outbox arg"), captureTrapSite())) as OutboxResult;
}


// ----------------------------------------------------------- feature-flag
/**
 * Feature-flag trap (PM sequence 2026-12-23h
 * slice 6): namespace-scoped flags with
 * deterministic rollout bucketing, host-owned and
 * journaled. `featureFlag({ name?, op, flag?,
 * rolloutPercent?, subject? })` with op "define" |
 * "check" | "status": `name` is the scope; define
 * declares flag + rolloutPercent (0..100, fixed per
 * scope per run — drift refuses, same percent is
 * named already-defined); check requires a defined
 * flag (unknown refuses named) and a subject, and
 * buckets deterministically by scope+subject hash
 * (bucket 0..99, enabled iff bucket <
 * rolloutPercent — the same subject buckets
 * identically across flags and replays). State is
 * journal-derived (`feature-flag-defined` /
 * `feature-flag-checked` / `feature-flag-status`),
 * exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result:
 * `{name, op, flag, subject, status,
 * rolloutPercent, bucket, enabled, flags}`.
 * Queryable outside the run: `agentts feature-flag
 * list <runId> [--name NAME] [--json]`. Bad
 * flag/op/percent/subject, fields on the wrong op,
 * secret-named name/flag/subject/field, unknown
 * fields, and direct-trap garbage refuse named
 * `FeatureFlagRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface FeatureFlagSpec {
  name?: string;
  op: "define" | "check" | "status";
  flag?: string;
  rolloutPercent?: number;
  subject?: string;
}
export interface FeatureFlagResult {
  name: string;
  op: "define" | "check" | "status";
  flag: string | null;
  subject: string | null;
  status: "defined" | "already-defined" | "enabled" | "disabled" | "status";
  rolloutPercent: number | null;
  bucket: number | null;
  enabled: boolean | null;
  flags: string[];
}
export function featureFlag(spec: FeatureFlagSpec): FeatureFlagResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `featureFlag spec ${JSON.stringify(spec)} is invalid — write featureFlag({ op: "define", flag, rolloutPercent })`,
    );
  }
  return trapAndRefreshBoundLocals("featureFlag", withTrapSite(toJsonValue(spec, "featureFlag arg"), captureTrapSite())) as FeatureFlagResult;
}


// ------------------------------------------------------- schema-migration
/**
 * Schema-migration trap (PM sequence 2026-12-23h
 * slice 7): versioned state migration chain,
 * host-owned and journaled. `schemaMigration({
 * name?, op, state?, fromVersion?, toVersion?,
 * steps? })` with op "migrate" | "status": migrate
 * applies a contiguous chain of declarative steps
 * (each `{from, to, rename?, set?, drop?}` with
 * to = from+1) from fromVersion to toVersion; a
 * backward migration, a missing/gap step, or a
 * fromVersion that is not the journaled current
 * version refuses named. Rename/drop of a missing
 * key and rename onto an existing key refuse named.
 * The migrated state and its hash are journaled
 * (`schema-migration-migrated` /
 * `schema-migration-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * fromVersion, toVersion, currentVersion, state,
 * stateHash, appliedSteps, migrations}`. Queryable
 * outside the run: `agentts schema-migration list
 * <runId> [--name NAME] [--json]`. Bad
 * op/versions/steps/state, fields on status,
 * secret-named name/state/field, unknown fields,
 * and direct-trap garbage refuse named
 * `SchemaMigrationRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface SchemaMigrationStep {
  from: number;
  to: number;
  rename?: { [key: string]: string };
  set?: JsonObject;
  drop?: string[];
}
export interface SchemaMigrationSpec {
  name?: string;
  op: "migrate" | "status";
  state?: JsonObject;
  fromVersion?: number;
  toVersion?: number;
  steps?: SchemaMigrationStep[];
}
export interface SchemaMigrationResult {
  name: string;
  op: "migrate" | "status";
  status: "migrated" | "status" | "unmigrated";
  fromVersion: number | null;
  toVersion: number | null;
  currentVersion: number | null;
  state: JsonObject | null;
  stateHash: string | null;
  appliedSteps: string[];
  migrations: number;
}
export function schemaMigration(
  spec: SchemaMigrationSpec,
): SchemaMigrationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `schemaMigration spec ${JSON.stringify(spec)} is invalid — write schemaMigration({ op: "migrate", state, fromVersion, toVersion, steps })`,
    );
  }
  return trapAndRefreshBoundLocals("schemaMigration", withTrapSite(toJsonValue(spec, "schemaMigration arg"), captureTrapSite())) as SchemaMigrationResult;
}


// ------------------------------------------------------- quota
/**
 * Quota trap (PM sequence 2026-12-23i
 * slice 1): durable named quota,
 * host-owned and journaled. `quota({ name?, op,
 * limit?, amount? })` with op "define" | "consume"
 * | "refund" | "status": define fixes the limit
 * (redefine with a different limit refuses named
 * as drift), consume draws amount (default 1) and
 * refuses named over-quota, refund returns amount
 * and refuses named over-refund; consuming an
 * undefined quota refuses named. Journaled
 * (`quota-defined` / `quota-consumed` /
 * `quota-refunded` / `quota-status`), exact across
 * SIGKILL replay, which returns the stored result
 * exactly once per call. Result: `{name, op,
 * status, limit, used, remaining, amount,
 * consumes}`. Queryable outside the run: `agentts
 * quota list <runId> [--name NAME] [--json]`. Bad
 * op/limit/amount, fields on the wrong op,
 * secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named
 * `QuotaRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface QuotaSpec {
  name?: string;
  op: "define" | "consume" | "refund" | "status";
  limit?: number;
  amount?: number;
}
export interface QuotaResult {
  name: string;
  op: "define" | "consume" | "refund" | "status";
  status: "defined" | "consumed" | "refunded" | "status" | "undefined";
  limit: number | null;
  used: number;
  remaining: number | null;
  amount: number;
  consumes: number;
}
export function quota(
  spec: QuotaSpec,
): QuotaResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `quota spec ${JSON.stringify(spec)} is invalid — write quota({ op: "consume", amount: 1 })`,
    );
  }
  return trapAndRefreshBoundLocals("quota", withTrapSite(toJsonValue(spec, "quota arg"), captureTrapSite())) as QuotaResult;
}


// ------------------------------------------------------- snapshot-diff
/**
 * Snapshot-diff trap (PM sequence 2026-12-23i
 * slice 2): durable named state
 * snapshots, host-owned and journaled.
 * `snapshotDiff({ name?, op, snapshot?, state?,
 * against? })` with op "capture" | "diff" |
 * "status": capture journals a named snapshot of a
 * JSON object state with its hash (re-capturing the
 * same snapshot with different state refuses named
 * as drift; identical re-capture is exact), diff
 * compares snapshot against `against` and returns
 * the added/removed/changed top-level keys exact,
 * an unknown snapshot on either side refuses
 * named. Journaled (`snapshot-diff-captured` /
 * `snapshot-diff-diffed` / `snapshot-diff-status`),
 * exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result:
 * `{name, op, status, snapshot, against, added,
 * removed, changed, stateHash, snapshots}`.
 * Queryable outside the run: `agentts snapshot-diff
 * list <runId> [--name NAME] [--json]`. Bad
 * op/snapshot/state, fields on the wrong op,
 * secret-named name/state/field, unknown fields,
 * and direct-trap garbage refuse named
 * `SnapshotDiffRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface SnapshotDiffSpec {
  name?: string;
  op: "capture" | "diff" | "status";
  snapshot?: string;
  state?: JsonObject;
  against?: string;
}
export interface SnapshotDiffResult {
  name: string;
  op: "capture" | "diff" | "status";
  status: "captured" | "diffed" | "status" | "empty";
  snapshot: string | null;
  against: string | null;
  added: string[];
  removed: string[];
  changed: string[];
  stateHash: string | null;
  snapshots: string[];
  state: JsonObject | null;
}
export function snapshotDiff(
  spec: SnapshotDiffSpec,
): SnapshotDiffResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `snapshotDiff spec ${JSON.stringify(spec)} is invalid — write snapshotDiff({ op: "capture", snapshot: "base", state })`,
    );
  }
  return trapAndRefreshBoundLocals("snapshotDiff", withTrapSite(toJsonValue(spec, "snapshotDiff arg"), captureTrapSite())) as SnapshotDiffResult;
}


// ------------------------------------------------------- vector-clock
/**
 * Vector-clock trap (PM sequence 2026-12-23i
 * slice 3): durable named causal
 * clock, host-owned and journaled. `vectorClock({
 * name?, op, node?, clock?, other? })` with op
 * "tick" | "merge" | "compare" | "status": tick
 * increments node's entry, merge folds a received
 * clock in elementwise-max (never regresses),
 * compare classifies the current clock against
 * `other` as "equal" | "before" | "after" |
 * "concurrent" exact. Journaled
 * (`vector-clock-ticked` / `vector-clock-merged` /
 * `vector-clock-compared` / `vector-clock-status`),
 * exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result:
 * `{name, op, status, node, clock, relation,
 * ticks}`. Queryable outside the run: `agentts
 * vector-clock list <runId> [--name NAME]
 * [--json]`. Bad op/node/clock, fields on the
 * wrong op, secret-named name/node/field, unknown
 * fields, and direct-trap garbage refuse named
 * `VectorClockRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface VectorClockSpec {
  name?: string;
  op: "tick" | "merge" | "compare" | "status";
  node?: string;
  clock?: { [node: string]: number };
  other?: { [node: string]: number };
}
export interface VectorClockResult {
  name: string;
  op: "tick" | "merge" | "compare" | "status";
  status: "ticked" | "merged" | "compared" | "status" | "empty";
  node: string | null;
  clock: { [node: string]: number };
  relation: "equal" | "before" | "after" | "concurrent" | null;
  ticks: number;
}
export function vectorClock(
  spec: VectorClockSpec,
): VectorClockResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `vectorClock spec ${JSON.stringify(spec)} is invalid — write vectorClock({ op: "tick", node: "ada" })`,
    );
  }
  return trapAndRefreshBoundLocals("vectorClock", withTrapSite(toJsonValue(spec, "vectorClock arg"), captureTrapSite())) as VectorClockResult;
}


// ------------------------------------------------------- leader-election
/**
 * Leader-election trap (PM sequence 2026-12-23i
 * slice 4): term/quorum leader
 * election, host-owned and journaled.
 * `leaderElection({ name?, op, candidate?, term?,
 * votes?, quorum? })` with op "campaign" |
 * "heartbeat" | "status": campaign wins when
 * votes >= quorum in a term newer than the
 * journaled term (insufficient votes journal a
 * lost campaign, not a refusal); a stale term, a
 * same-term rival winner (split-brain), and a
 * heartbeat from a non-leader or stale term refuse
 * named. Journaled (`leader-election-elected` /
 * `leader-election-lost` /
 * `leader-election-heartbeat` /
 * `leader-election-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * leader, term, votes, quorum, heartbeats}`.
 * Queryable outside the run: `agentts
 * leader-election list <runId> [--name NAME]
 * [--json]`. Bad op/candidate/term/votes/quorum,
 * fields on the wrong op, secret-named
 * name/candidate/field, unknown fields, and
 * direct-trap garbage refuse named
 * `LeaderElectionRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface LeaderElectionSpec {
  name?: string;
  op: "campaign" | "heartbeat" | "status";
  candidate?: string;
  term?: number;
  votes?: number;
  quorum?: number;
}
export interface LeaderElectionResult {
  name: string;
  op: "campaign" | "heartbeat" | "status";
  status: "elected" | "lost" | "heartbeat" | "status" | "leaderless";
  leader: string | null;
  term: number;
  votes: number | null;
  quorum: number | null;
  heartbeats: number;
}
export function leaderElection(
  spec: LeaderElectionSpec,
): LeaderElectionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `leaderElection spec ${JSON.stringify(spec)} is invalid — write leaderElection({ op: "campaign", candidate: "ada", term: 1, votes: 2, quorum: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("leaderElection", withTrapSite(toJsonValue(spec, "leaderElection arg"), captureTrapSite())) as LeaderElectionResult;
}


// ------------------------------------------------------- merkle-proof
/**
 * Merkle-proof trap (PM sequence 2026-12-23i
 * slice 5): Merkle inclusion proofs,
 * host-owned and journaled. `merkleProof({ name?,
 * op, leaves?, leaf?, index?, proof? })` with op
 * "commit" | "prove" | "verify" | "status": commit
 * hashes string leaves into a sha256 Merkle root
 * (re-committing different leaves refuses named as
 * drift), prove returns the inclusion proof path
 * for an index, verify checks a leaf + proof
 * against the committed root and refuses named on
 * tamper. Journaled (`merkle-proof-committed` /
 * `merkle-proof-proved` / `merkle-proof-verified` /
 * `merkle-proof-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, root,
 * leaf, index, proof, leaves, valid}`. Queryable
 * outside the run: `agentts merkle-proof list
 * <runId> [--name NAME] [--json]`. Bad
 * op/leaves/leaf/index/proof, fields on the wrong
 * op, secret-named name/leaf/field, unknown
 * fields, and direct-trap garbage refuse named
 * `MerkleProofRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface MerkleProofStep {
  hash: string;
  side: "left" | "right";
}
export interface MerkleProofSpec {
  name?: string;
  op: "commit" | "prove" | "verify" | "status";
  leaves?: string[];
  leaf?: string;
  index?: number;
  proof?: MerkleProofStep[];
}
export interface MerkleProofResult {
  name: string;
  op: "commit" | "prove" | "verify" | "status";
  status: "committed" | "proved" | "verified" | "status" | "uncommitted";
  root: string | null;
  leaf: string | null;
  index: number | null;
  proof: MerkleProofStep[];
  leaves: number;
  valid: boolean | null;
  leafList: string[] | null;
}
export function merkleProof(
  spec: MerkleProofSpec,
): MerkleProofResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `merkleProof spec ${JSON.stringify(spec)} is invalid — write merkleProof({ op: "commit", leaves: ["a", "b"] })`,
    );
  }
  return trapAndRefreshBoundLocals("merkleProof", withTrapSite(toJsonValue(spec, "merkleProof arg"), captureTrapSite())) as MerkleProofResult;
}


// ------------------------------------------------------- blackboard
/**
 * Blackboard trap (PM sequence 2026-12-23i
 * slice 6): multi-agent shared board,
 * host-owned and journaled. `blackboard({ name?,
 * op, id?, topic?, payload?, by?, result? })` with
 * op "post" | "claim" | "resolve" | "status": post
 * adds an entry (duplicate id refuses named),
 * claim takes an open entry for `by` exactly once
 * (unknown or already-claimed refuses named),
 * resolve closes a claimed entry by its claimant
 * only. Journaled (`blackboard-posted` /
 * `blackboard-claimed` / `blackboard-resolved` /
 * `blackboard-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, id,
 * topic, claimedBy, open, claimed, resolved}` with
 * entry id lists. Queryable outside the run:
 * `agentts blackboard list <runId> [--name NAME]
 * [--json]`. Bad op/id/topic/by, fields on the
 * wrong op, secret-named name/payload/field,
 * unknown fields, and direct-trap garbage refuse
 * named `BlackboardRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface BlackboardSpec {
  name?: string;
  op: "post" | "claim" | "resolve" | "status";
  id?: string;
  topic?: string;
  payload?: JsonObject;
  by?: string;
  result?: JsonObject;
}
export interface BlackboardResult {
  name: string;
  op: "post" | "claim" | "resolve" | "status";
  status: "posted" | "claimed" | "resolved" | "status" | "empty";
  id: string | null;
  topic: string | null;
  claimedBy: string | null;
  open: string[];
  claimed: string[];
  resolved: string[];
  payload: JsonObject | null;
  result: JsonObject | null;
}
export function blackboard(
  spec: BlackboardSpec,
): BlackboardResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `blackboard spec ${JSON.stringify(spec)} is invalid — write blackboard({ op: "post", id: "t1", topic: "plan" })`,
    );
  }
  return trapAndRefreshBoundLocals("blackboard", withTrapSite(toJsonValue(spec, "blackboard arg"), captureTrapSite())) as BlackboardResult;
}


// ------------------------------------------------------- drift-detection
/**
 * Drift-detection trap (PM sequence 2026-12-23i
 * slice 7): distribution drift checks,
 * host-owned and journaled. `driftDetection({
 * name?, op, samples?, threshold? })` with op
 * "baseline" | "check" | "status": baseline fixes
 * the mean/stddev of numeric samples (a different
 * re-baseline refuses named as drift), check
 * compares new samples' mean shift in baseline
 * stddevs against threshold (default 2) and
 * journals "stable" or "drifted" exact; checking
 * before a baseline refuses named. Journaled
 * (`drift-detection-baseline` /
 * `drift-detection-checked` /
 * `drift-detection-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * baselineMean, baselineStddev, mean, shift,
 * threshold, samples, checks}`. Queryable outside
 * the run: `agentts drift-detection list <runId>
 * [--name NAME] [--json]`. Bad op/samples/threshold,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `DriftDetectionRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface DriftDetectionSpec {
  name?: string;
  op: "baseline" | "check" | "status";
  samples?: number[];
  threshold?: number;
}
export interface DriftDetectionResult {
  name: string;
  op: "baseline" | "check" | "status";
  status: "baseline" | "stable" | "drifted" | "status" | "unbaselined";
  baselineMean: number | null;
  baselineStddev: number | null;
  mean: number | null;
  shift: number | null;
  threshold: number | null;
  samples: number;
  checks: number;
}
export function driftDetection(
  spec: DriftDetectionSpec,
): DriftDetectionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `driftDetection spec ${JSON.stringify(spec)} is invalid — write driftDetection({ op: "baseline", samples: [10, 12, 11] })`,
    );
  }
  return trapAndRefreshBoundLocals("driftDetection", withTrapSite(toJsonValue(spec, "driftDetection arg"), captureTrapSite())) as DriftDetectionResult;
}


// ------------------------------------------------------- bloom-filter
/**
 * Bloom-filter trap (PM sequence 2026-12-23j
 * slice 1): durable named membership checks,
 * host-owned and journaled. `bloomFilter({
 * name?, op, item? })` with op
 * "add" | "check" | "status". Add sets the item's 4 hash bits in a 256-bit filter; check answers maybe-present only when every bit is set, otherwise definite-absent exact.
 * Journaled
 * (`bloom-filter-added` /
`bloom-filter-checked` /
`bloom-filter-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * item, items, setBits, bits, hashes, positions}`. Queryable outside
 * the run: `agentts bloom-filter list <runId>
 * [--name NAME] [--json]`. Bad op/item,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `BloomFilterRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BloomFilterSpec {
  name?: string;
  op: "add" | "check" | "status";
  item?: string;
}
export interface BloomFilterResult {
  name: string;
  op: "add" | "check" | "status";
  status: "added" | "maybe-present" | "absent" | "status" | "empty";
  item: string | null;
  items: number;
  setBits: number;
  bits: number;
  hashes: number;
  positions: number[];
}
export function bloomFilter(
  spec: BloomFilterSpec,
): BloomFilterResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `bloomFilter spec ${JSON.stringify(spec)} is invalid — write bloomFilter({ op: "add", item: "alpha" })`,
    );
  }
  return trapAndRefreshBoundLocals("bloomFilter", withTrapSite(toJsonValue(spec, "bloomFilter arg"), captureTrapSite())) as BloomFilterResult;
}


// ------------------------------------------------------- hyperloglog
/**
 * HyperLogLog trap (PM sequence 2026-12-23j
 * slice 2): durable named cardinality estimation,
 * host-owned and journaled. `hyperLogLog({
 * name?, op, item? })` with op
 * "add" | "estimate" | "status". Add updates one of 256 registers from the item hash; estimate applies linear counting in the small range and the harmonic-mean estimator above it, exact from journaled registers.
 * Journaled
 * (`hyperloglog-added` /
`hyperloglog-estimated` /
`hyperloglog-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * item, items, estimate, registersUsed, registers, register, rho}`. Queryable outside
 * the run: `agentts hyperloglog list <runId>
 * [--name NAME] [--json]`. Bad op/item,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `HyperLogLogRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface HyperLogLogSpec {
  name?: string;
  op: "add" | "estimate" | "status";
  item?: string;
}
export interface HyperLogLogResult {
  name: string;
  op: "add" | "estimate" | "status";
  status: "added" | "estimated" | "status" | "empty";
  item: string | null;
  items: number;
  estimate: number;
  registersUsed: number;
  registers: number;
  register: number | null;
  rho: number | null;
}
export function hyperLogLog(
  spec: HyperLogLogSpec,
): HyperLogLogResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `hyperLogLog spec ${JSON.stringify(spec)} is invalid — write hyperLogLog({ op: "add", item: "alpha" })`,
    );
  }
  return trapAndRefreshBoundLocals("hyperLogLog", withTrapSite(toJsonValue(spec, "hyperLogLog arg"), captureTrapSite())) as HyperLogLogResult;
}


// ------------------------------------------------------- escrow
/**
 * Escrow trap (PM sequence 2026-12-23j
 * slice 3): durable named escrow settlement,
 * host-owned and journaled. `escrow({
 * name?, op, amount?, by?, to? })` with op
 * "hold" | "release" | "refund" | "status". Hold fixes amount and parties; release or refund settles exactly once — settling before a hold, a second hold, and double-settle refuse named.
 * Journaled
 * (`escrow-held` /
`escrow-released` /
`escrow-refunded` /
`escrow-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * amount, by, to, holds, settles}`. Queryable outside
 * the run: `agentts escrow list <runId>
 * [--name NAME] [--json]`. Bad op/amount/party,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `EscrowRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface EscrowSpec {
  name?: string;
  op: "hold" | "release" | "refund" | "status";
  amount?: number;
  by?: string;
  to?: string;
}
export interface EscrowResult {
  name: string;
  op: "hold" | "release" | "refund" | "status";
  status: "held" | "released" | "refunded" | "status" | "empty";
  amount: number | null;
  by: string | null;
  to: string | null;
  holds: number;
  settles: number;
}
export function escrow(
  spec: EscrowSpec,
): EscrowResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `escrow spec ${JSON.stringify(spec)} is invalid — write escrow({ op: "hold", amount: 100, by: "alice", to: "bob" })`,
    );
  }
  return trapAndRefreshBoundLocals("escrow", withTrapSite(toJsonValue(spec, "escrow arg"), captureTrapSite())) as EscrowResult;
}


// ------------------------------------------------------- auction
/**
 * Auction trap (PM sequence 2026-12-23j
 * slice 4): durable named auctions,
 * host-owned and journaled. `auction({
 * name?, op, item?, reserve?, bidder?, amount? })` with op
 * "open" | "bid" | "close" | "status". Open fixes item and reserve; each bid must beat the high bid; close names the winner exact at or above reserve, otherwise no-sale — bidding before open or after close and low bids refuse named.
 * Journaled
 * (`auction-opened` /
`auction-bid` /
`auction-closed` /
`auction-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * item, reserve, highBid, highBidder, bids, winner}`. Queryable outside
 * the run: `agentts auction list <runId>
 * [--name NAME] [--json]`. Bad op/item/reserve/bid,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `AuctionRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface AuctionSpec {
  name?: string;
  op: "open" | "bid" | "close" | "status";
  item?: string;
  reserve?: number;
  bidder?: string;
  amount?: number;
}
export interface AuctionResult {
  name: string;
  op: "open" | "bid" | "close" | "status";
  status: "opened" | "leading" | "sold" | "no-sale" | "open" | "closed" | "empty";
  item: string | null;
  reserve: number | null;
  highBid: number | null;
  highBidder: string | null;
  bids: number;
  winner: string | null;
}
export function auction(
  spec: AuctionSpec,
): AuctionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `auction spec ${JSON.stringify(spec)} is invalid — write auction({ op: "open", item: "vase", reserve: 50 })`,
    );
  }
  return trapAndRefreshBoundLocals("auction", withTrapSite(toJsonValue(spec, "auction arg"), captureTrapSite())) as AuctionResult;
}


// ------------------------------------------------------- invite
/**
 * Invite trap (PM sequence 2026-12-23j
 * slice 5): durable named invite redemption,
 * host-owned and journaled. `invite({
 * name?, op, code?, by?, maxUses? })` with op
 * "issue" | "redeem" | "status". Issue fixes the code and use bound; redeem consumes one use exact — wrong code, redeeming before issue, re-issue, and exhausted invites refuse named.
 * Journaled
 * (`invite-issued` /
`invite-redeemed` /
`invite-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * code, uses, maxUses, remaining, by}`. Queryable outside
 * the run: `agentts invite list <runId>
 * [--name NAME] [--json]`. Bad op/code/maxUses,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `InviteRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface InviteSpec {
  name?: string;
  op: "issue" | "redeem" | "status";
  code?: string;
  by?: string;
  maxUses?: number;
}
export interface InviteResult {
  name: string;
  op: "issue" | "redeem" | "status";
  status: "issued" | "redeemed" | "status" | "empty";
  code: string | null;
  uses: number;
  maxUses: number | null;
  remaining: number | null;
  by: string | null;
}
export function invite(
  spec: InviteSpec,
): InviteResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `invite spec ${JSON.stringify(spec)} is invalid — write invite({ op: "issue", code: "OPEN-1", maxUses: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("invite", withTrapSite(toJsonValue(spec, "invite arg"), captureTrapSite())) as InviteResult;
}


// ------------------------------------------------------- streak
/**
 * Streak trap (PM sequence 2026-12-23j
 * slice 6): durable named failure streaks,
 * host-owned and journaled. `streak({
 * name?, op, outcome?, threshold? })` with op
 * "record" | "status" | "reset". Record appends a success/failure outcome; the current failure streak, best streak, and alert at threshold are exact from the journal, and reset clears the streak without erasing totals.
 * Journaled
 * (`streak-recorded` /
`streak-status` /
`streak-reset`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * outcome, currentFailures, bestFailures, total, successes, failures, threshold, alert}`. Queryable outside
 * the run: `agentts streak list <runId>
 * [--name NAME] [--json]`. Bad op/outcome/threshold,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `StreakRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface StreakSpec {
  name?: string;
  op: "record" | "status" | "reset";
  outcome?: "success" | "failure";
  threshold?: number;
}
export interface StreakResult {
  name: string;
  op: "record" | "status" | "reset";
  status: "recorded" | "status" | "reset" | "empty";
  outcome: "success" | "failure" | null;
  currentFailures: number;
  bestFailures: number;
  total: number;
  successes: number;
  failures: number;
  threshold: number;
  alert: boolean;
}
export function streak(
  spec: StreakSpec,
): StreakResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `streak spec ${JSON.stringify(spec)} is invalid — write streak({ op: "record", outcome: "failure" })`,
    );
  }
  return trapAndRefreshBoundLocals("streak", withTrapSite(toJsonValue(spec, "streak arg"), captureTrapSite())) as StreakResult;
}


// ------------------------------------------------------- calibration
/**
 * Calibration trap (PM sequence 2026-12-23j
 * slice 7): durable named forecast calibration,
 * host-owned and journaled. `calibration({
 * name?, op, probability?, outcome? })` with op
 * "record" | "status". Record appends a probability/outcome pair; Brier score, threshold accuracy, mean probability, and base rate are exact from the journal.
 * Journaled
 * (`calibration-recorded` /
`calibration-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * probability, outcome, records, brier, accuracy, meanProbability, baseRate}`. Queryable outside
 * the run: `agentts calibration list <runId>
 * [--name NAME] [--json]`. Bad op/probability/outcome,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `CalibrationRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface CalibrationSpec {
  name?: string;
  op: "record" | "status";
  probability?: number;
  outcome?: boolean;
}
export interface CalibrationResult {
  name: string;
  op: "record" | "status";
  status: "recorded" | "status" | "empty";
  probability: number | null;
  outcome: boolean | null;
  records: number;
  brier: number | null;
  accuracy: number | null;
  meanProbability: number | null;
  baseRate: number | null;
}
export function calibration(
  spec: CalibrationSpec,
): CalibrationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `calibration spec ${JSON.stringify(spec)} is invalid — write calibration({ op: "record", probability: 0.9, outcome: true })`,
    );
  }
  return trapAndRefreshBoundLocals("calibration", withTrapSite(toJsonValue(spec, "calibration arg"), captureTrapSite())) as CalibrationResult;
}

// ------------------------------------------------------- count-min-sketch
/**
 * Count-min-sketch trap (PM sequence 2026-12-23k
 * slice 1): durable named frequency sketch,
 * host-owned and journaled. `countMinSketch({
 * name?, op, item?, count? })` with op
 * "add" | "estimate" | "status". Add increments the depth-4 width-16 counters by count (default 1); estimate is the counter minimum, exact and overestimate are named against the journal, and errorBound is ceil(e/width * total) exact.
 * Journaled
 * (`count-min-sketch-added` /
`count-min-sketch-estimated` /
`count-min-sketch-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * item, count, estimate, exact, overestimate, errorBound, total, distinct, width, depth}`. Queryable outside
 * the run: `agentts count-min-sketch list <runId>
 * [--name NAME] [--json]`. Bad op/item/count,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `CountMinSketchRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface CountMinSketchSpec {
  name?: string;
  op: "add" | "estimate" | "status";
  item?: string;
  count?: number;
}
export interface CountMinSketchResult {
  name: string;
  op: "add" | "estimate" | "status";
  status: "added" | "estimated" | "status" | "empty";
  item: string | null;
  count: number | null;
  estimate: number | null;
  exact: number | null;
  overestimate: number | null;
  errorBound: number;
  total: number;
  distinct: number;
  width: number;
  depth: number;
}
export function countMinSketch(
  spec: CountMinSketchSpec,
): CountMinSketchResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `countMinSketch spec ${JSON.stringify(spec)} is invalid — write countMinSketch({ op: "add", item: "alpha" })`,
    );
  }
  return trapAndRefreshBoundLocals("countMinSketch", withTrapSite(toJsonValue(spec, "countMinSketch arg"), captureTrapSite())) as CountMinSketchResult;
}

// ------------------------------------------------------- reservoir
/**
 * Reservoir trap (PM sequence 2026-12-23k
 * slice 2): durable named reservoir sampling,
 * host-owned and journaled. `reservoir({
 * name?, op, item?, size?, seed? })` with op
 * "add" | "sample" | "status". The first add fixes size and seed (later drift refused named); Algorithm R with a seeded mulberry32 stream replays from the journal, so the sample and replacement count are exact.
 * Journaled
 * (`reservoir-added` /
`reservoir-sampled` /
`reservoir-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * item, size, seed, seen, sample, replacements}`. Queryable outside
 * the run: `agentts reservoir list <runId>
 * [--name NAME] [--json]`. Bad op/item/size/seed, size/seed drift, missing size/seed on first add,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `ReservoirRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ReservoirSpec {
  name?: string;
  op: "add" | "sample" | "status";
  item?: string;
  size?: number;
  seed?: number;
}
export interface ReservoirResult {
  name: string;
  op: "add" | "sample" | "status";
  status: "added" | "sampled" | "status" | "empty";
  item: string | null;
  size: number | null;
  seed: number | null;
  seen: number;
  sample: string[];
  replacements: number;
}
export function reservoir(
  spec: ReservoirSpec,
): ReservoirResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `reservoir spec ${JSON.stringify(spec)} is invalid — write reservoir({ op: "add", item: "alpha", size: 3, seed: 42 })`,
    );
  }
  return trapAndRefreshBoundLocals("reservoir", withTrapSite(toJsonValue(spec, "reservoir arg"), captureTrapSite())) as ReservoirResult;
}

// ------------------------------------------------------- gossip
/**
 * Gossip trap (PM sequence 2026-12-23k
 * slice 3): durable named peer state merge,
 * host-owned and journaled. `gossip({
 * name?, op, peer?, version?, value? })` with op
 * "merge" | "status". Merge carries one peer's versioned value; higher version wins exact, an equal version with the same value is a journaled duplicate, stale versions and equal-version conflicts refuse named.
 * Journaled
 * (`gossip-merged` /
`gossip-duplicate` /
`gossip-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * peer, version, value, state, peers, totalVersion, merges, duplicates}`. Queryable outside
 * the run: `agentts gossip list <runId>
 * [--name NAME] [--json]`. Bad op/peer/version/value, stale version, equal-version conflict,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `GossipRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface GossipSpec {
  name?: string;
  op: "merge" | "status";
  peer?: string;
  version?: number;
  value?: string;
}
export interface GossipResult {
  name: string;
  op: "merge" | "status";
  status: "merged" | "duplicate" | "status" | "empty";
  peer: string | null;
  version: number | null;
  value: string | null;
  state: Record<string, { version: number; value: string }>;
  peers: number;
  totalVersion: number;
  merges: number;
  duplicates: number;
}
export function gossip(
  spec: GossipSpec,
): GossipResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `gossip spec ${JSON.stringify(spec)} is invalid — write gossip({ op: "merge", peer: "ada", version: 1, value: "up" })`,
    );
  }
  return trapAndRefreshBoundLocals("gossip", withTrapSite(toJsonValue(spec, "gossip arg"), captureTrapSite())) as GossipResult;
}

// ------------------------------------------------------- anti-entropy
/**
 * Anti-entropy trap (PM sequence 2026-12-23k
 * slice 4): durable named digest compare and repair,
 * host-owned and journaled. `antiEntropy({
 * name?, op, key?, version?, peer? })` with op
 * "record" | "compare" | "repair" | "status". Record sets one local key version (regression refused named); compare against a peer digest map names the exact pull/push divergence; repair pulls the peer's newer entries exact, leaving only the push side divergent.
 * Journaled
 * (`anti-entropy-recorded` /
`anti-entropy-compared` /
`anti-entropy-repaired` /
`anti-entropy-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, version, entries, digest, peerDigest, pull, push, divergent, repaired}`. Queryable outside
 * the run: `agentts anti-entropy list <runId>
 * [--name NAME] [--json]`. Bad op/key/version/peer, version regression,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `AntiEntropyRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface AntiEntropySpec {
  name?: string;
  op: "record" | "compare" | "repair" | "status";
  key?: string;
  version?: number;
  peer?: Record<string, number>;
}
export interface AntiEntropyResult {
  name: string;
  op: "record" | "compare" | "repair" | "status";
  status: "recorded" | "compared" | "repaired" | "status" | "empty";
  key: string | null;
  version: number | null;
  entries: number;
  digest: string;
  peerDigest: string | null;
  pull: string[];
  push: string[];
  divergent: number | null;
  repaired: number;
  entriesAfter?: Record<string, number>;
}
export function antiEntropy(
  spec: AntiEntropySpec,
): AntiEntropyResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `antiEntropy spec ${JSON.stringify(spec)} is invalid — write antiEntropy({ op: "record", key: "alpha", version: 1 })`,
    );
  }
  return trapAndRefreshBoundLocals("antiEntropy", withTrapSite(toJsonValue(spec, "antiEntropy arg"), captureTrapSite())) as AntiEntropyResult;
}

// ------------------------------------------------------- two-phase-commit
/**
 * Two-phase-commit trap (PM sequence 2026-12-23k
 * slice 5): durable named two-phase commit decision,
 * host-owned and journaled. `twoPhaseCommit({
 * name?, op, participant?, vote? })` with op
 * "prepare" | "commit" | "abort" | "status". Prepare records one participant vote exactly once; commit requires at least one prepare and every vote yes (a mixed decision refuses named); abort and commit are each exactly once and prepare after a decision refuses named.
 * Journaled
 * (`two-phase-commit-prepared` /
`two-phase-commit-committed` /
`two-phase-commit-aborted` /
`two-phase-commit-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * participant, vote, participants, yesVotes, noVotes, decision}`. Queryable outside
 * the run: `agentts two-phase-commit list <runId>
 * [--name NAME] [--json]`. Bad op/participant/vote, repeat participant, mixed decision, decision twice, prepare after decision,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `TwoPhaseCommitRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface TwoPhaseCommitSpec {
  name?: string;
  op: "prepare" | "commit" | "abort" | "status";
  participant?: string;
  vote?: "yes" | "no";
}
export interface TwoPhaseCommitResult {
  name: string;
  op: "prepare" | "commit" | "abort" | "status";
  status: "prepared" | "committed" | "aborted" | "status" | "empty";
  participant: string | null;
  vote: "yes" | "no" | null;
  participants: number;
  yesVotes: number;
  noVotes: number;
  decision: "commit" | "abort" | null;
}
export function twoPhaseCommit(
  spec: TwoPhaseCommitSpec,
): TwoPhaseCommitResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `twoPhaseCommit spec ${JSON.stringify(spec)} is invalid — write twoPhaseCommit({ op: "prepare", participant: "ada", vote: "yes" })`,
    );
  }
  return trapAndRefreshBoundLocals("twoPhaseCommit", withTrapSite(toJsonValue(spec, "twoPhaseCommit arg"), captureTrapSite())) as TwoPhaseCommitResult;
}

// ------------------------------------------------------- log-replication
/**
 * Log-replication trap (PM sequence 2026-12-23k
 * slice 6): durable named log append and replication,
 * host-owned and journaled. `logReplication({
 * name?, op, entry?, follower?, index? })` with op
 * "append" | "replicate" | "commit" | "status". Append assigns the next index exact; replicate advances one follower by exactly its next index (a gap or beyond-the-log index refuses named); commit advances the commit index only to a replicated index, never backwards.
 * Journaled
 * (`log-replication-appended` /
`log-replication-replicated` /
`log-replication-committed` /
`log-replication-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * entry, follower, index, entries, commitIndex, followers, lag}`. Queryable outside
 * the run: `agentts log-replication list <runId>
 * [--name NAME] [--json]`. Bad op/entry/follower/index, replication gap, beyond-the-log, unreplicated or regressing commit,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `LogReplicationRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface LogReplicationSpec {
  name?: string;
  op: "append" | "replicate" | "commit" | "status";
  entry?: string;
  follower?: string;
  index?: number;
}
export interface LogReplicationResult {
  name: string;
  op: "append" | "replicate" | "commit" | "status";
  status: "appended" | "replicated" | "committed" | "status" | "empty";
  entry: string | null;
  follower: string | null;
  index: number | null;
  entries: number;
  commitIndex: number;
  followers: Record<string, number>;
  lag: number;
}
export function logReplication(
  spec: LogReplicationSpec,
): LogReplicationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `logReplication spec ${JSON.stringify(spec)} is invalid — write logReplication({ op: "append", entry: "alpha" })`,
    );
  }
  return trapAndRefreshBoundLocals("logReplication", withTrapSite(toJsonValue(spec, "logReplication arg"), captureTrapSite())) as LogReplicationResult;
}

// ------------------------------------------------------- crdt-counter
/**
 * CRDT-counter trap (PM sequence 2026-12-23k
 * slice 7): durable named per-replica counter merge,
 * host-owned and journaled. `crdtCounter({
 * name?, op, replica?, amount?, counts? })` with op
 * "increment" | "merge" | "status". Increment adds amount (default 1) to one replica exact; merge takes the elementwise maximum of a counts map exact, and a counts entry below the known replica count is a regression refused named.
 * Journaled
 * (`crdt-counter-incremented` /
`crdt-counter-merged` /
`crdt-counter-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * replica, amount, counts, total, replicas, changed}`. Queryable outside
 * the run: `agentts crdt-counter list <runId>
 * [--name NAME] [--json]`. Bad op/replica/amount/counts, merge regression,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `CrdtCounterRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface CrdtCounterSpec {
  name?: string;
  op: "increment" | "merge" | "status";
  replica?: string;
  amount?: number;
  counts?: Record<string, number>;
}
export interface CrdtCounterResult {
  name: string;
  op: "increment" | "merge" | "status";
  status: "incremented" | "merged" | "status" | "empty";
  replica: string | null;
  amount: number | null;
  counts: Record<string, number>;
  total: number;
  replicas: number;
  changed: number;
}
export function crdtCounter(
  spec: CrdtCounterSpec,
): CrdtCounterResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `crdtCounter spec ${JSON.stringify(spec)} is invalid — write crdtCounter({ op: "increment", replica: "ada", amount: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("crdtCounter", withTrapSite(toJsonValue(spec, "crdtCounter arg"), captureTrapSite())) as CrdtCounterResult;
}

// ------------------------------------------------------- bulkhead
/**
 * Bulkhead trap (PM sequence 2026-12-23l
 * slice 1): durable named isolation pools, pool-full refusal named, pools independent,
 * host-owned and journaled. `bulkhead({
 * name?, pool?, capacity? })` with op
 * "open" | "acquire" | "release" | "status". Open creates a named pool with a fixed capacity; acquire takes one slot from that pool only (a full pool refuses named, other pools are unaffected); release returns one slot (releasing an empty pool refuses named). Items encode every pool as pool=inUse/capacity sorted; total is slots in use, count is pools, value is the named pool's slots in use (capacity on open).
 * Journaled
 * (`bulkhead-opened` / `bulkhead-acquired` / `bulkhead-released` / `bulkhead-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts bulkhead list <runId>
 * [--name NAME] [--json]`. Bad op/pool/capacity, pool full, release of an empty or unknown pool, reopening a pool,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `BulkheadRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BulkheadSpec {
  name?: string;
  op: "open" | "acquire" | "release" | "status";
  pool?: string;
  capacity?: number;
}
export interface BulkheadResult {
  name: string;
  op: "open" | "acquire" | "release" | "status";
  status: "opened" | "acquired" | "released" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function bulkhead(
  spec: BulkheadSpec,
): BulkheadResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `bulkhead spec ${JSON.stringify(spec)} is invalid — write bulkhead({ op: "open", pool: "ada", capacity: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("bulkhead", withTrapSite(toJsonValue(spec, "bulkhead arg"), captureTrapSite())) as BulkheadResult;
}

// ------------------------------------------------------- token-bucket
/**
 * Token-bucket trap (PM sequence 2026-12-23l
 * slice 2): durable named refill/consume, over-consume refused named, time exact,
 * host-owned and journaled. `tokenBucket({
 * name?, capacity?, rate?, tokens?, ticks? })` with op
 * "open" | "consume" | "status". Open creates the bucket full at capacity with a refill rate per tick; consume first refills rate*ticks capped at capacity (time is explicit ticks, exact — no wall clock), then deducts tokens, and consuming more than the refilled balance refuses named. Items encode capacity and rate; total is the balance, count is tokens consumed in all, value is capacity on open and tokens on consume.
 * Journaled
 * (`token-bucket-opened` / `token-bucket-consumed` / `token-bucket-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts token-bucket list <runId>
 * [--name NAME] [--json]`. Bad op/capacity/rate/tokens/ticks, over-consume, consuming before open, reopening,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `TokenBucketRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface TokenBucketSpec {
  name?: string;
  op: "open" | "consume" | "status";
  capacity?: number;
  rate?: number;
  tokens?: number;
  ticks?: number;
}
export interface TokenBucketResult {
  name: string;
  op: "open" | "consume" | "status";
  status: "opened" | "consumed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function tokenBucket(
  spec: TokenBucketSpec,
): TokenBucketResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `tokenBucket spec ${JSON.stringify(spec)} is invalid — write tokenBucket({ op: "open", capacity: 10, rate: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("tokenBucket", withTrapSite(toJsonValue(spec, "tokenBucket arg"), captureTrapSite())) as TokenBucketResult;
}

// ------------------------------------------------------- consistent-hash
/**
 * Consistent-hash trap (PM sequence 2026-12-23l
 * slice 3): durable named ring add/remove/lookup, remap minimal exact,
 * host-owned and journaled. `consistentHash({
 * name?, node?, key?, weight? })` with op
 * "add" | "remove" | "lookup" | "status". Add places weight virtual nodes on a 1000-position ring (FNV-1a with a finalizer mix, position exact); lookup hashes the key and returns the next virtual node's owner as key>owner with the key position as value; remove drops a node's virtual nodes so only its keys remap — every other key keeps its owner exact. Items encode nodes as node=weight sorted; total is ring points, count is nodes.
 * Journaled
 * (`consistent-hash-added` / `consistent-hash-removed` / `consistent-hash-looked-up` / `consistent-hash-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts consistent-hash list <runId>
 * [--name NAME] [--json]`. Bad op/node/key/weight, duplicate or unknown node, lookup on an empty ring,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `ConsistentHashRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ConsistentHashSpec {
  name?: string;
  op: "add" | "remove" | "lookup" | "status";
  node?: string;
  key?: string;
  weight?: number;
}
export interface ConsistentHashResult {
  name: string;
  op: "add" | "remove" | "lookup" | "status";
  status: "added" | "removed" | "looked-up" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function consistentHash(
  spec: ConsistentHashSpec,
): ConsistentHashResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `consistentHash spec ${JSON.stringify(spec)} is invalid — write consistentHash({ op: "add", node: "ada", weight: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("consistentHash", withTrapSite(toJsonValue(spec, "consistentHash arg"), captureTrapSite())) as ConsistentHashResult;
}

// ------------------------------------------------------- quorum-read
/**
 * Quorum-read trap (PM sequence 2026-12-23l
 * slice 4): durable named replica versions, quorum wins, stale quorum refused named,
 * host-owned and journaled. `quorumRead({
 * name?, replica?, version?, data?, quorum?, minVersion? })` with op
 * "write" | "read" | "status". Write records one replica's version and data (a replica's version never regresses); read with quorum R returns the R-th highest replica version — the version at least R replicas have reached — with that version's data as key, and a read whose quorum version is below minVersion refuses stale named. Items encode replicas as replica=version:data sorted; total is replicas, count is the quorum on read and replicas otherwise, value is the version.
 * Journaled
 * (`quorum-read-written` / `quorum-read-read` / `quorum-read-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts quorum-read list <runId>
 * [--name NAME] [--json]`. Bad op/replica/version/data/quorum/minVersion, version regression, quorum larger than the replica count, stale quorum,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `QuorumReadRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface QuorumReadSpec {
  name?: string;
  op: "write" | "read" | "status";
  replica?: string;
  version?: number;
  data?: string;
  quorum?: number;
  minVersion?: number;
}
export interface QuorumReadResult {
  name: string;
  op: "write" | "read" | "status";
  status: "written" | "read" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function quorumRead(
  spec: QuorumReadSpec,
): QuorumReadResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `quorumRead spec ${JSON.stringify(spec)} is invalid — write quorumRead({ op: "write", replica: "ada", version: 3, data: "red" })`,
    );
  }
  return trapAndRefreshBoundLocals("quorumRead", withTrapSite(toJsonValue(spec, "quorumRead arg"), captureTrapSite())) as QuorumReadResult;
}

// ------------------------------------------------------- shard-map
/**
 * Shard-map trap (PM sequence 2026-12-23l
 * slice 5): durable named shard assignment/rebalance, move plan exact, unassigned refused named,
 * host-owned and journaled. `shardMap({
 * name?, shard?, node?, nodes? })` with op
 * "assign" | "rebalance" | "status". Assign places one shard on one node exactly once; rebalance deals the sorted shards round-robin over the sorted target nodes (counts differ by at most one), returns the exact move plan as key (shard:from>to joined, or none) and applies it journaled; rebalancing with no shards or no nodes refuses unassigned named. Items encode the assignment as shard=node sorted; total is shards, count is distinct nodes (target nodes on rebalance), value is moves on rebalance.
 * Journaled
 * (`shard-map-assigned` / `shard-map-rebalanced` / `shard-map-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts shard-map list <runId>
 * [--name NAME] [--json]`. Bad op/shard/node/nodes, duplicate shard, duplicate or empty target nodes, rebalance with nothing assigned,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `ShardMapRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ShardMapSpec {
  name?: string;
  op: "assign" | "rebalance" | "status";
  shard?: string;
  node?: string;
  nodes?: string[];
}
export interface ShardMapResult {
  name: string;
  op: "assign" | "rebalance" | "status";
  status: "assigned" | "rebalanced" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function shardMap(
  spec: ShardMapSpec,
): ShardMapResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `shardMap spec ${JSON.stringify(spec)} is invalid — write shardMap({ op: "assign", shard: "s1", node: "ada" })`,
    );
  }
  return trapAndRefreshBoundLocals("shardMap", withTrapSite(toJsonValue(spec, "shardMap arg"), captureTrapSite())) as ShardMapResult;
}

// ------------------------------------------------------- minhash
/**
 * MinHash trap (PM sequence 2026-12-23l
 * slice 6): durable named signature merge, similarity estimate bounded named,
 * host-owned and journaled. `minHash({
 * name?, item?, signature? })` with op
 * "add" | "merge" | "estimate" | "status". Add folds one element into an 8-position MinHash signature (position i is the minimum FNV-1a-mix hash of i:element over the set, 0..999 exact); merge takes the elementwise minimum of another 8-position signature exact; estimate compares against a signature and returns value = matching positions x125 (the Jaccard estimate in permille, standard error at most 354 permille at k=8 — the bound is named, the count is exact). Items are the signature positions; total is elements added, count is matching positions on estimate and 8 otherwise.
 * Journaled
 * (`minhash-added` / `minhash-merged` / `minhash-estimated` / `minhash-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts minhash list <runId>
 * [--name NAME] [--json]`. Bad op/item/signature, duplicate element, a signature that is not 8 positions in 0..999, estimating an empty sketch,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `MinHashRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface MinHashSpec {
  name?: string;
  op: "add" | "merge" | "estimate" | "status";
  item?: string;
  signature?: number[];
}
export interface MinHashResult {
  name: string;
  op: "add" | "merge" | "estimate" | "status";
  status: "added" | "merged" | "estimated" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function minHash(
  spec: MinHashSpec,
): MinHashResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `minHash spec ${JSON.stringify(spec)} is invalid — write minHash({ op: "add", item: "alpha" })`,
    );
  }
  return trapAndRefreshBoundLocals("minHash", withTrapSite(toJsonValue(spec, "minHash arg"), captureTrapSite())) as MinHashResult;
}

// ------------------------------------------------------- t-digest
/**
 * T-digest trap (PM sequence 2026-12-23l
 * slice 7): durable named quantile sketch add/merge/quantile, error bounded named,
 * host-owned and journaled. `tDigest({
 * name?, sample?, centroids?, permille? })` with op
 * "add" | "merge" | "quantile" | "status". Add folds one integer sample into at most 4 centroids (mean:count, sorted; past 4 the closest adjacent pair merges at its weighted mean exact); merge folds in foreign centroids the same way; quantile at permille returns the nearest-rank centroid mean as value — exact while centroids stay unmerged, and after a merge the answer lies inside the merged centroid's span, the named error bound. Items encode centroids as mean:count; total is samples, count is centroids.
 * Journaled
 * (`t-digest-added` / `t-digest-merged` / `t-digest-quantile` / `t-digest-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts t-digest list <runId>
 * [--name NAME] [--json]`. Bad op/sample/centroids/permille, quantile of an empty digest,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `TDigestRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface TDigestSpec {
  name?: string;
  op: "add" | "merge" | "quantile" | "status";
  sample?: number;
  centroids?: string[];
  permille?: number;
}
export interface TDigestResult {
  name: string;
  op: "add" | "merge" | "quantile" | "status";
  status: "added" | "merged" | "quantile" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function tDigest(
  spec: TDigestSpec,
): TDigestResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `tDigest spec ${JSON.stringify(spec)} is invalid — write tDigest({ op: "add", sample: 10 })`,
    );
  }
  return trapAndRefreshBoundLocals("tDigest", withTrapSite(toJsonValue(spec, "tDigest arg"), captureTrapSite())) as TDigestResult;
}

// ------------------------------------------------------- ucb-bandit
/**
 * UCB-bandit trap (PM sequence 2026-12-23m
 * slice 1): durable named arms pull/reward/choose, UCB1 score exact milli, unpulled arm first, unknown arm refused named,
 * host-owned and journaled. `ucbBandit({
 * name?, op, arm?, rewardMilli? })` with op
 * "add" | "pull" | "choose" | "status". Add registers an arm (duplicate refused); pull records an integer rewardMilli in 0..1000 for a known arm; choose returns the UCB1 arm as key — an unpulled arm first (insertion order, value null: its bonus is unbounded, named), else the arm maximizing meanMilli + round(1000*sqrt(2*ln(totalPulls)/pulls)) as value, ties by insertion order. Items encode arms as arm:pulls:rewardSumMilli in insertion order; total is pulls, count is arms.
 * Journaled
 * (`ucb-bandit-added` / `ucb-bandit-pulled` / `ucb-bandit-chosen` / `ucb-bandit-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts ucb-bandit list <runId>
 * [--name NAME] [--json]`. Bad op/arm/rewardMilli, duplicate arm, pull of an unknown arm, choose with no arms,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `UcbBanditRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface UcbBanditSpec {
  name?: string;
  op: "add" | "pull" | "choose" | "status";
  arm?: string;
  rewardMilli?: number;
}
export interface UcbBanditResult {
  name: string;
  op: "add" | "pull" | "choose" | "status";
  status: "added" | "pulled" | "chosen" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function ucbBandit(
  spec: UcbBanditSpec,
): UcbBanditResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `ucbBandit spec ${JSON.stringify(spec)} is invalid — write ucbBandit({ op: "add", arm: "alpha" })`,
    );
  }
  return trapAndRefreshBoundLocals("ucbBandit", withTrapSite(toJsonValue(spec, "ucbBandit arg"), captureTrapSite())) as UcbBanditResult;
}

// ------------------------------------------------------- beam-search
/**
 * Beam-search trap (PM sequence 2026-12-23m
 * slice 2): durable named beam expand/prune, width bounded exact, duplicate state keeps best score,
 * host-owned and journaled. `beamSearch({
 * name?, op, state?, score?, width? })` with op
 * "expand" | "prune" | "status". Expand adds a candidate state with an integer score (a duplicate state keeps its best score, changed only when it improves); prune keeps exactly the top width states (score descending, state ascending on ties) and reports the dropped count as changed; status reports the top state as key and its score as value. Items encode the beam as state:score in rank order; total is the score sum, count is the beam size.
 * Journaled
 * (`beam-search-expanded` / `beam-search-pruned` / `beam-search-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts beam-search list <runId>
 * [--name NAME] [--json]`. Bad op/state/score/width, prune of an empty beam,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `BeamSearchRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BeamSearchSpec {
  name?: string;
  op: "expand" | "prune" | "status";
  state?: string;
  score?: number;
  width?: number;
}
export interface BeamSearchResult {
  name: string;
  op: "expand" | "prune" | "status";
  status: "expanded" | "pruned" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function beamSearch(
  spec: BeamSearchSpec,
): BeamSearchResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `beamSearch spec ${JSON.stringify(spec)} is invalid — write beamSearch({ op: "expand", state: "alpha", score: 10 })`,
    );
  }
  return trapAndRefreshBoundLocals("beamSearch", withTrapSite(toJsonValue(spec, "beamSearch arg"), captureTrapSite())) as BeamSearchResult;
}

// ------------------------------------------------------- union-find
/**
 * Union-find trap (PM sequence 2026-12-23m
 * slice 3): durable named disjoint sets union/find, union by rank and path compression exact, unknown element refused named,
 * host-owned and journaled. `unionFind({
 * name?, op, element?, other? })` with op
 * "add" | "union" | "find" | "status". Add registers an element as its own set (duplicate refused); union merges the two elements' sets by rank (tie: the first element's root wins and its rank grows) and returns the root as key and the merged component size as value, changed 0 when already one set; find returns the root as key and the path length walked as value, compressing the path (changed counts repointed nodes). Items encode element:parent:rank sorted by element; total is elements, count is components.
 * Journaled
 * (`union-find-added` / `union-find-united` / `union-find-found` / `union-find-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts union-find list <runId>
 * [--name NAME] [--json]`. Bad op/element/other, union of an element with itself, union/find of an unknown element,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `UnionFindRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface UnionFindSpec {
  name?: string;
  op: "add" | "union" | "find" | "status";
  element?: string;
  other?: string;
}
export interface UnionFindResult {
  name: string;
  op: "add" | "union" | "find" | "status";
  status: "added" | "united" | "found" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function unionFind(
  spec: UnionFindSpec,
): UnionFindResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `unionFind spec ${JSON.stringify(spec)} is invalid — write unionFind({ op: "add", element: "alpha" })`,
    );
  }
  return trapAndRefreshBoundLocals("unionFind", withTrapSite(toJsonValue(spec, "unionFind arg"), captureTrapSite())) as UnionFindResult;
}

// ------------------------------------------------------- inverted-index
/**
 * Inverted-index trap (PM sequence 2026-12-23m
 * slice 4): durable named postings add/search, AND-intersection exact, unknown term empty exact,
 * host-owned and journaled. `invertedIndex({
 * name?, op, doc?, terms? })` with op
 * "add" | "search" | "status". Add indexes a doc under its terms (re-adding a doc replaces its postings exactly); search returns the AND-intersection of the terms' postings as key (docs joined with +, null when empty — an unknown term intersects to empty, exact) and the hit count as value. Items encode postings as term:doc+doc sorted by term, docs sorted; total is postings, count is terms.
 * Journaled
 * (`inverted-index-added` / `inverted-index-searched` / `inverted-index-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts inverted-index list <runId>
 * [--name NAME] [--json]`. Bad op/doc/terms (empty, duplicated, or secret-named terms),
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `InvertedIndexRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface InvertedIndexSpec {
  name?: string;
  op: "add" | "search" | "status";
  doc?: string;
  terms?: string[];
}
export interface InvertedIndexResult {
  name: string;
  op: "add" | "search" | "status";
  status: "added" | "searched" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function invertedIndex(
  spec: InvertedIndexSpec,
): InvertedIndexResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `invertedIndex spec ${JSON.stringify(spec)} is invalid — write invertedIndex({ op: "add", doc: "doc1", terms: ["alpha"] })`,
    );
  }
  return trapAndRefreshBoundLocals("invertedIndex", withTrapSite(toJsonValue(spec, "invertedIndex arg"), captureTrapSite())) as InvertedIndexResult;
}

// ------------------------------------------------------- watermark
/**
 * Watermark trap (PM sequence 2026-12-23m
 * slice 5): durable named stream watermark observe/advance, monotonic exact, late event refused named,
 * host-owned and journaled. `watermark({
 * name?, op, eventTime?, lateness? })` with op
 * "observe" | "advance" | "status". Observe records an event time (out-of-order is fine while it is past the watermark; an event at or before the watermark is late and refused named, nothing journaled); advance sets the watermark to maxSeen minus lateness, monotonic — an advance that would not move it reports held, changed 0, exact. Items encode max/seen/watermark; total is maxSeen, count is events observed, value is the event time or the watermark.
 * Journaled
 * (`watermark-observed` / `watermark-advanced` / `watermark-held` / `watermark-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts watermark list <runId>
 * [--name NAME] [--json]`. Bad op/eventTime/lateness, advance before any event, a late event at or before the watermark,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `WatermarkRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface WatermarkSpec {
  name?: string;
  op: "observe" | "advance" | "status";
  eventTime?: number;
  lateness?: number;
}
export interface WatermarkResult {
  name: string;
  op: "observe" | "advance" | "status";
  status: "observed" | "advanced" | "held" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function watermark(
  spec: WatermarkSpec,
): WatermarkResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `watermark spec ${JSON.stringify(spec)} is invalid — write watermark({ op: "observe", eventTime: 100 })`,
    );
  }
  return trapAndRefreshBoundLocals("watermark", withTrapSite(toJsonValue(spec, "watermark arg"), captureTrapSite())) as WatermarkResult;
}

// ------------------------------------------------------- mvcc
/**
 * MVCC trap (PM sequence 2026-12-23m
 * slice 6): durable named versions begin/write/read/commit, snapshot isolation exact, write-write conflict refused named,
 * host-owned and journaled. `mvcc({
 * name?, op, tx?, key?, data? })` with op
 * "begin" | "write" | "read" | "commit" | "abort" | "status". Begin opens a transaction at the current committed version (its snapshot); write buffers a key/data pair in the transaction; read sees the latest committed version at or before the snapshot (snapshot isolation exact — later commits are invisible; an own buffered write reads back with value null, an unseen key value null); commit publishes buffered writes at the next version, refusing named when a written key gained a committed version after the snapshot (the transaction stays open to abort); abort discards it. Items encode committed versions as key@version=data and transactions as tx@snapshot=state[:key=data+...] sorted; total is committed versions, count is open transactions.
 * Journaled
 * (`mvcc-begun` / `mvcc-written` / `mvcc-read` / `mvcc-committed` / `mvcc-aborted` / `mvcc-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts mvcc list <runId>
 * [--name NAME] [--json]`. Bad op/tx/key/data, duplicate or unknown or closed transaction, a write-write commit conflict,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `MvccRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface MvccSpec {
  name?: string;
  op: "begin" | "write" | "read" | "commit" | "abort" | "status";
  tx?: string;
  key?: string;
  data?: string;
}
export interface MvccResult {
  name: string;
  op: "begin" | "write" | "read" | "commit" | "abort" | "status";
  status: "begun" | "written" | "read" | "committed" | "aborted" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function mvcc(
  spec: MvccSpec,
): MvccResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `mvcc spec ${JSON.stringify(spec)} is invalid — write mvcc({ op: "begin", tx: "tx1" })`,
    );
  }
  return trapAndRefreshBoundLocals("mvcc", withTrapSite(toJsonValue(spec, "mvcc arg"), captureTrapSite())) as MvccResult;
}

// ------------------------------------------------------- or-set
/**
 * OR-set trap (PM sequence 2026-12-23m
 * slice 7): durable named observed-remove set add/remove/merge, concurrent add wins exact, remove of unseen refused named,
 * host-owned and journaled. `orSet({
 * name?, op, element?, replica?, entries? })` with op
 * "add" | "remove" | "merge" | "status". Add tags the element with the replica's next counter (element@replica:counter); remove tombstones exactly the tags observed live (a concurrent add under an unobserved tag survives — add wins); merge unions foreign entries (live or !-tombstoned), a tombstone beating the same tag, changed counting entries that were new. Items encode live entries and !tombstones sorted; total is distinct live elements, count is live tags.
 * Journaled
 * (`or-set-added` / `or-set-removed` / `or-set-merged` / `or-set-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts or-set list <runId>
 * [--name NAME] [--json]`. Bad op/element/replica/entries, remove of an element with no live tag,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `OrSetRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface OrSetSpec {
  name?: string;
  op: "add" | "remove" | "merge" | "status";
  element?: string;
  replica?: string;
  entries?: string[];
}
export interface OrSetResult {
  name: string;
  op: "add" | "remove" | "merge" | "status";
  status: "added" | "removed" | "merged" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function orSet(
  spec: OrSetSpec,
): OrSetResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `orSet spec ${JSON.stringify(spec)} is invalid — write orSet({ op: "add", element: "alpha", replica: "r1" })`,
    );
  }
  return trapAndRefreshBoundLocals("orSet", withTrapSite(toJsonValue(spec, "orSet arg"), captureTrapSite())) as OrSetResult;
}

// ------------------------------------------------------- capability-attenuation
/**
 * Capability-attenuation trap (PM sequence 2026-12-23n
 * slice 1): durable named grant/attenuate/check/revoke, child rights a strict subset with expiry/depth bounds, widening or expired use refused named,
 * host-owned and journaled. `capabilityAttenuation({
 * name?, op, cap?, parent?, rights?, expiry?, depth?, right?, now? })` with op
 * "grant" | "attenuate" | "check" | "revoke" | "status". Grant mints a root capability with rights, an expiry tick, and a remaining delegation depth; attenuate mints a child whose rights must be a subset of the parent's, whose expiry must not exceed the parent's, and whose depth must be strictly smaller — any widening refuses named. Check proves a live capability carries a right at a tick not past expiry (expired use refuses named); revoke tombstones a capability and every live descendant. Items encode [!]cap|parent|expiry|depth|rights sorted; total is live capabilities, count is live rights.
 * Journaled
 * (`capability-attenuation-granted` / `capability-attenuation-attenuated` / `capability-attenuation-checked` / `capability-attenuation-revoked` / `capability-attenuation-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts capability-attenuation list <runId>
 * [--name NAME] [--json]`. Bad op/cap/parent/rights/expiry/depth/right/now, duplicate or unknown capability, widening attenuation, missing right, expired check,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `CapabilityAttenuationRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface CapabilityAttenuationSpec {
  name?: string;
  op: "grant" | "attenuate" | "check" | "revoke" | "status";
  cap?: string;
  parent?: string;
  rights?: string[];
  expiry?: number;
  depth?: number;
  right?: string;
  now?: number;
}
export interface CapabilityAttenuationResult {
  name: string;
  op: "grant" | "attenuate" | "check" | "revoke" | "status";
  status: "granted" | "attenuated" | "checked" | "revoked" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function capabilityAttenuation(
  spec: CapabilityAttenuationSpec,
): CapabilityAttenuationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `capabilityAttenuation spec ${JSON.stringify(spec)} is invalid — write capabilityAttenuation({ op: "grant", cap: "root", rights: ["read"], expiry: 100, depth: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("capabilityAttenuation", withTrapSite(toJsonValue(spec, "capabilityAttenuation arg"), captureTrapSite())) as CapabilityAttenuationResult;
}

// ------------------------------------------------------- hash-chain-audit
/**
 * Hash-chain audit trap (PM sequence 2026-12-23n
 * slice 2): durable named append/verify/status, each record binds previous hash plus payload hash, tamper/gap/fork refused named,
 * host-owned and journaled. `hashChainAudit({
 * name?, op, payload?, entries? })` with op
 * "append" | "verify" | "status". Append binds the payload to the chain head: hash is the first 16 hex of sha256(prevHash:payload), genesis prev is sixteen zeros. Verify with entries (seq:hash:payload) recomputes the chain from genesis — a hash that does not recompute is tamper, a non-contiguous sequence is a gap, a duplicate sequence or a record disagreeing with the journaled chain at its sequence is a fork, each refused named; verify without entries recomputes the journaled chain itself. Items encode seq:hash:prev:payload in order; total and count are records, key is the head hash.
 * Journaled
 * (`hash-chain-audit-appended` / `hash-chain-audit-verified` / `hash-chain-audit-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts hash-chain-audit list <runId>
 * [--name NAME] [--json]`. Bad op/payload/entries, tampered hash, sequence gap, forked record,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `HashChainAuditRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface HashChainAuditSpec {
  name?: string;
  op: "append" | "verify" | "status";
  payload?: string;
  entries?: string[];
}
export interface HashChainAuditResult {
  name: string;
  op: "append" | "verify" | "status";
  status: "appended" | "verified" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function hashChainAudit(
  spec: HashChainAuditSpec,
): HashChainAuditResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `hashChainAudit spec ${JSON.stringify(spec)} is invalid — write hashChainAudit({ op: "append", payload: "alpha" })`,
    );
  }
  return trapAndRefreshBoundLocals("hashChainAudit", withTrapSite(toJsonValue(spec, "hashChainAudit arg"), captureTrapSite())) as HashChainAuditResult;
}

// ------------------------------------------------------- policy-decision
/**
 * Policy-decision trap (PM sequence 2026-12-23n
 * slice 3): durable named rule add/evaluate/status, deny-overrides with obligations exact, unknown attribute/action refused named,
 * host-owned and journaled. `policyDecision({
 * name?, op, rule?, effect?, action?, attr?, value?, obligations?, attrs? })` with op
 * "add" | "evaluate" | "status". Add registers a rule (effect allow or deny) matching one action when attr=value, carrying obligations. Evaluate matches rules for the action against the presented attrs: any matching deny decides denied (deny-overrides) with the union of matching deny obligations, else any matching allow decides allowed with its obligations union, else default denied with none. An action no rule covers, or an attribute key no rule for that action knows, refuses named. Items encode rule|effect|action|attr=value|obligations sorted; total is rules, count is distinct actions, value on evaluate is deciding matches.
 * Journaled
 * (`policy-decision-added` / `policy-decision-evaluated` / `policy-decision-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed, obligations}`. Queryable outside
 * the run: `agentts policy-decision list <runId>
 * [--name NAME] [--json]`. Bad op/rule/effect/action/attr/value/obligations/attrs, duplicate rule, unknown action, unknown attribute,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `PolicyDecisionRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface PolicyDecisionSpec {
  name?: string;
  op: "add" | "evaluate" | "status";
  rule?: string;
  effect?: string;
  action?: string;
  attr?: string;
  value?: string;
  obligations?: string[];
  attrs?: string[];
}
export interface PolicyDecisionResult {
  name: string;
  op: "add" | "evaluate" | "status";
  status: "added" | "allowed" | "denied" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  obligations: string[];
}
export function policyDecision(
  spec: PolicyDecisionSpec,
): PolicyDecisionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `policyDecision spec ${JSON.stringify(spec)} is invalid — write policyDecision({ op: "add", rule: "allow-read", effect: "allow", action: "read", attr: "role", value: "viewer" })`,
    );
  }
  return trapAndRefreshBoundLocals("policyDecision", withTrapSite(toJsonValue(spec, "policyDecision arg"), captureTrapSite())) as PolicyDecisionResult;
}

// ------------------------------------------------------- edf-scheduler
/**
 * EDF-scheduler trap (PM sequence 2026-12-23n
 * slice 4): durable named submit/complete/next/status, earliest-deadline-first with admission feasibility exact, infeasible/duplicate refused named,
 * host-owned and journaled. `edfScheduler({
 * name?, op, job?, deadline?, duration?, now? })` with op
 * "submit" | "complete" | "next" | "status". Submit admits a job only if the pending set plus it is EDF-feasible from now: sorted by deadline (ties by submission sequence), cumulative duration must meet every deadline, else the job that would miss refuses named. Next names the earliest-deadline pending job with its slack; complete tombstones a pending job. Duplicate job names (pending or completed), completing an unknown job, and next on an empty schedule refuse named. Items encode [!]job|deadline|duration|seq in deadline order; total is pending jobs, count is pending duration.
 * Journaled
 * (`edf-scheduler-submitted` / `edf-scheduler-completed` / `edf-scheduler-next` / `edf-scheduler-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts edf-scheduler list <runId>
 * [--name NAME] [--json]`. Bad op/job/deadline/duration/now, duplicate job, infeasible admission, unknown completion, empty next,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `EdfSchedulerRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface EdfSchedulerSpec {
  name?: string;
  op: "submit" | "complete" | "next" | "status";
  job?: string;
  deadline?: number;
  duration?: number;
  now?: number;
}
export interface EdfSchedulerResult {
  name: string;
  op: "submit" | "complete" | "next" | "status";
  status: "submitted" | "completed" | "next" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function edfScheduler(
  spec: EdfSchedulerSpec,
): EdfSchedulerResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `edfScheduler spec ${JSON.stringify(spec)} is invalid — write edfScheduler({ op: "submit", job: "alpha", deadline: 10, duration: 4, now: 0 })`,
    );
  }
  return trapAndRefreshBoundLocals("edfScheduler", withTrapSite(toJsonValue(spec, "edfScheduler arg"), captureTrapSite())) as EdfSchedulerResult;
}

// ------------------------------------------------------- weighted-fair-queue
/**
 * Weighted-fair-queue trap (PM sequence 2026-12-23n
 * slice 5): durable named enqueue/dequeue/status, virtual-finish ordering exact across weights, empty/unknown queue refused named,
 * host-owned and journaled. `weightedFairQueue({
 * name?, op, queue?, weight?, item?, size? })` with op
 * "enqueue" | "dequeue" | "status". Enqueue stamps the item with a virtual finish tag in milli-units: start is the later of the queue's last finish tag and the virtual time (the smallest finish tag still pending, else zero), finish is start plus size*1000/weight, which must divide exactly. Dequeue removes the smallest finish tag (ties by sequence), globally or within a named queue; a queue's weight is fixed at first enqueue. Empty dequeue, unknown queue, weight change, duplicate pending item, and indivisible size/weight refuse named. Items encode I|seq|queue|item|size|finishMilli and Q|queue|weight|vfinishMilli sorted; total is pending items, count is queues.
 * Journaled
 * (`weighted-fair-queue-enqueued` / `weighted-fair-queue-dequeued` / `weighted-fair-queue-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed, seqHigh}`. Queryable outside
 * the run: `agentts weighted-fair-queue list <runId>
 * [--name NAME] [--json]`. Bad op/queue/weight/item/size, weight change, indivisible size, duplicate item, empty dequeue, unknown queue,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `WeightedFairQueueRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface WeightedFairQueueSpec {
  name?: string;
  op: "enqueue" | "dequeue" | "status";
  queue?: string;
  weight?: number;
  item?: string;
  size?: number;
}
export interface WeightedFairQueueResult {
  name: string;
  op: "enqueue" | "dequeue" | "status";
  status: "enqueued" | "dequeued" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  seqHigh: number;
}
export function weightedFairQueue(
  spec: WeightedFairQueueSpec,
): WeightedFairQueueResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `weightedFairQueue spec ${JSON.stringify(spec)} is invalid — write weightedFairQueue({ op: "enqueue", queue: "fast", weight: 2, item: "a1", size: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("weightedFairQueue", withTrapSite(toJsonValue(spec, "weightedFairQueue arg"), captureTrapSite())) as WeightedFairQueueResult;
}

// ------------------------------------------------------- a-star-planner
/**
 * A-star planner trap (PM sequence 2026-12-23n
 * slice 6): durable named plan/status over bounded graph edges plus admissible heuristic values, optimal path/cost exact, unreachable/inadmissible refused named,
 * host-owned and journaled. `aStarPlanner({
 * name?, op, edges?, heuristic?, start?, goal? })` with op
 * "plan" | "status". Plan runs A-star over the bounded directed graph (edges from>to:cost), expanding the open node with smallest f=g+h, ties by h then node name, so the returned path and cost are optimal and exact. Heuristic values (node=value, missing is zero) must be consistent — h(u) <= cost + h(v) on every edge and h(goal) = 0 — else inadmissible refuses named; unreachable goal, unknown start/goal, duplicate and self edges refuse named. Items are the path nodes in order; total is path nodes, count is expanded nodes, value is path cost. Status replays the last plan.
 * Journaled
 * (`a-star-planner-planned` / `a-star-planner-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed}`. Queryable outside
 * the run: `agentts a-star-planner list <runId>
 * [--name NAME] [--json]`. Bad op/edges/heuristic/start/goal, duplicate or self edge, unknown node, inadmissible heuristic, unreachable goal,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `AStarPlannerRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface AStarPlannerSpec {
  name?: string;
  op: "plan" | "status";
  edges?: string[];
  heuristic?: string[];
  start?: string;
  goal?: string;
}
export interface AStarPlannerResult {
  name: string;
  op: "plan" | "status";
  status: "planned" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
}
export function aStarPlanner(
  spec: AStarPlannerSpec,
): AStarPlannerResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `aStarPlanner spec ${JSON.stringify(spec)} is invalid — write aStarPlanner({ op: "plan", edges: ["s>a:1", "a>g:2"], heuristic: ["s=3", "a=2", "g=0"], start: "s", goal: "g" })`,
    );
  }
  return trapAndRefreshBoundLocals("aStarPlanner", withTrapSite(toJsonValue(spec, "aStarPlanner arg"), captureTrapSite())) as AStarPlannerResult;
}

// ------------------------------------------------------- topological-plan
/**
 * Topological-plan trap (PM sequence 2026-12-23n
 * slice 7): durable named add-edge/plan/status, deterministic dependency order exact, cycle/self-edge/unknown refused named with cycle members,
 * host-owned and journaled. `topologicalPlan({
 * name?, op, from?, to?, node? })` with op
 * "addEdge" | "plan" | "status". AddEdge records that from must precede to; an edge closing a cycle refuses named with the cycle members in order, as do self-edges and duplicates. Plan returns the deterministic dependency order (Kahn, lexicographically smallest ready node first); status does the same and, given a node, reports its 1-based position — an unknown node refuses named. Items are the sorted edges on addEdge and the order on plan/status, with edges carried alongside; total is nodes, count is edges.
 * Journaled
 * (`topological-plan-edge-added` / `topological-plan-planned` / `topological-plan-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed, edges}`. Queryable outside
 * the run: `agentts topological-plan list <runId>
 * [--name NAME] [--json]`. Bad op/from/to/node, self-edge, duplicate edge, cycle with members, unknown node,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `TopologicalPlanRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface TopologicalPlanSpec {
  name?: string;
  op: "addEdge" | "plan" | "status";
  from?: string;
  to?: string;
  node?: string;
}
export interface TopologicalPlanResult {
  name: string;
  op: "addEdge" | "plan" | "status";
  status: "added" | "planned" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  edges: string[];
}
export function topologicalPlan(
  spec: TopologicalPlanSpec,
): TopologicalPlanResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `topologicalPlan spec ${JSON.stringify(spec)} is invalid — write topologicalPlan({ op: "addEdge", from: "fetch", to: "build" })`,
    );
  }
  return trapAndRefreshBoundLocals("topologicalPlan", withTrapSite(toJsonValue(spec, "topologicalPlan arg"), captureTrapSite())) as TopologicalPlanResult;
}


// ------------------------------------------------------- knapsack
/**
 * Knapsack trap (PM sequence 2026-12-23o
 * slice 1): durable named add-item/select/status, exact 0/1 knapsack max-value subset under a hard capacity, duplicate/non-positive/over-bound refused named,
 * host-owned and journaled. `knapsack({name?, op, item?, weight?, value?, capacity?})` with op
 * "addItem" | "select" | "status". AddItem records a named item with positive integer weight and value (at most 64 items); select runs the exact 0/1 dynamic program under the given capacity (0..10000) and returns the maximum-value subset — ties break to the lexicographically smallest sorted pick list — with items as the picks, value the total value, and total the weight used. Status lists every item and, given an item, reports its weight; an unknown item refuses named. Detail carries every item as item:weight:value sorted, picks carries the last selection.
 * Journaled
 * (`knapsack-item-added` / `knapsack-selected` / `knapsack-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, picks, detail}`. Queryable outside
 * the run: `agentts knapsack list <runId>
 * [--name NAME] [--json]`. Bad op/item/weight/value/capacity, duplicate item, non-positive weight or value, over-bound capacity, unknown item,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `KnapsackRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface KnapsackSpec {
  name?: string;
  op: "addItem" | "select" | "status";
  item?: string;
  weight?: number;
  value?: number;
  capacity?: number;
}
export interface KnapsackResult {
  name: string;
  op: "addItem" | "select" | "status";
  status: "added" | "selected" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  picks: string[];
  detail: string[];
}
export function knapsack(
  spec: KnapsackSpec,
): KnapsackResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `knapsack spec ${JSON.stringify(spec)} is invalid — write knapsack({ op: "addItem", item: "alpha", weight: 3, value: 4 })`,
    );
  }
  return trapAndRefreshBoundLocals("knapsack", withTrapSite(toJsonValue(spec, "knapsack arg"), captureTrapSite())) as KnapsackResult;
}


// ------------------------------------------------------- stable-matching
/**
 * StableMatching trap (PM sequence 2026-12-23o
 * slice 2): durable named propose/rank/match/status, Gale-Shapley agent-to-task assignment exact with no blocking pair, incomplete/duplicate preference lists refused named,
 * host-owned and journaled. `stableMatching({name?, op, agent?, receiver?, prefs?})` with op
 * "propose" | "rank" | "match" | "status". Propose registers an agent's strict preference list over receivers; rank registers a receiver's strict ranking over agents. Match runs Gale-Shapley (agents propose in lexicographic order) and returns pairs as agent>receiver sorted by agent — the agent-optimal stable matching, no blocking pair. Match refuses named when the lists are incomplete: a preferred receiver with no ranking, a ranking missing an agent, or unequal sides. Status reports the pairs and, given an agent, its matched receiver; an unknown agent refuses named. Proposals and rankings carry every list as name:pref1,pref2 sorted by name.
 * Journaled
 * (`stable-matching-proposed` / `stable-matching-ranked` / `stable-matching-matched` / `stable-matching-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, pairs, proposals, rankings}`. Queryable outside
 * the run: `agentts stable-matching list <runId>
 * [--name NAME] [--json]`. Bad op/agent/receiver/prefs, duplicate agent or receiver, duplicate or empty preference list, incomplete lists at match, unknown agent,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `StableMatchingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface StableMatchingSpec {
  name?: string;
  op: "propose" | "rank" | "match" | "status";
  agent?: string;
  receiver?: string;
  prefs?: string[];
}
export interface StableMatchingResult {
  name: string;
  op: "propose" | "rank" | "match" | "status";
  status: "proposed" | "ranked" | "matched" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  pairs: string[];
  proposals: string[];
  rankings: string[];
}
export function stableMatching(
  spec: StableMatchingSpec,
): StableMatchingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `stableMatching spec ${JSON.stringify(spec)} is invalid — write stableMatching({ op: "propose", agent: "ann", prefs: ["xray", "yankee"] })`,
    );
  }
  return trapAndRefreshBoundLocals("stableMatching", withTrapSite(toJsonValue(spec, "stableMatching arg"), captureTrapSite())) as StableMatchingResult;
}


// ------------------------------------------------------- aho-corasick
/**
 * AhoCorasick trap (PM sequence 2026-12-23o
 * slice 3): durable named add-pattern/scan/status, multi-pattern guardrail scan reports every match with offsets exact including overlaps, duplicate/empty pattern refused named,
 * host-owned and journaled. `ahoCorasick({name?, op, pattern?, text?})` with op
 * "addPattern" | "scan" | "status". AddPattern registers a lowercase pattern (at most 64 patterns of at most 32 chars); scan runs the Aho-Corasick automaton (trie plus failure links) over the text in one pass and reports every match, overlaps included, as pattern@start sorted by start offset then pattern, with value the match count and total the text length. Status lists the patterns and, given a pattern, reports its length; an unknown pattern refuses named. Patterns carries the registered set sorted.
 * Journaled
 * (`aho-corasick-pattern-added` / `aho-corasick-scanned` / `aho-corasick-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, patterns}`. Queryable outside
 * the run: `agentts aho-corasick list <runId>
 * [--name NAME] [--json]`. Bad op/pattern/text, duplicate or empty pattern, scan with no patterns, unknown pattern,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `AhoCorasickRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface AhoCorasickSpec {
  name?: string;
  op: "addPattern" | "scan" | "status";
  pattern?: string;
  text?: string;
}
export interface AhoCorasickResult {
  name: string;
  op: "addPattern" | "scan" | "status";
  status: "added" | "scanned" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  patterns: string[];
}
export function ahoCorasick(
  spec: AhoCorasickSpec,
): AhoCorasickResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `ahoCorasick spec ${JSON.stringify(spec)} is invalid — write ahoCorasick({ op: "addPattern", pattern: "she" })`,
    );
  }
  return trapAndRefreshBoundLocals("ahoCorasick", withTrapSite(toJsonValue(spec, "ahoCorasick arg"), captureTrapSite())) as AhoCorasickResult;
}


// ------------------------------------------------------- trie
/**
 * Trie trap (PM sequence 2026-12-23o
 * slice 4): durable named insert/complete/status, prefix completion over tool/command vocabulary exact in lexicographic order with bounded limit, empty prefix/term refused named,
 * host-owned and journaled. `trie({name?, op, term?, prefix?, limit?})` with op
 * "insert" | "complete" | "status". Insert registers a term in the vocabulary (at most 512 terms); complete walks the prefix trie and returns every term carrying the prefix in lexicographic order, bounded by limit (1..50, default 10), with value the number returned and total the full match count before bounding. Status lists the vocabulary and, given a term, reports its length; an unknown term refuses named. Terms carries the whole vocabulary sorted.
 * Journaled
 * (`trie-inserted` / `trie-completed` / `trie-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, terms}`. Queryable outside
 * the run: `agentts trie list <runId>
 * [--name NAME] [--json]`. Bad op/term/prefix/limit, duplicate or empty term, empty prefix, over-bound limit, unknown term,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `TrieRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface TrieSpec {
  name?: string;
  op: "insert" | "complete" | "status";
  term?: string;
  prefix?: string;
  limit?: number;
}
export interface TrieResult {
  name: string;
  op: "insert" | "complete" | "status";
  status: "inserted" | "completed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  terms: string[];
}
export function trie(
  spec: TrieSpec,
): TrieResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `trie spec ${JSON.stringify(spec)} is invalid — write trie({ op: "insert", term: "deploy" })`,
    );
  }
  return trapAndRefreshBoundLocals("trie", withTrapSite(toJsonValue(spec, "trie arg"), captureTrapSite())) as TrieResult;
}


// ------------------------------------------------------- viterbi
/**
 * Viterbi trap (PM sequence 2026-12-23o
 * slice 5): durable named decode/status over bounded states/observations with milli log-scores, most-likely state path exact, unknown observation/ragged rows refused named,
 * host-owned and journaled. `viterbi({name?, op, states?, symbols?, observations?, startScores?, transitionScores?, emissionScores?})` with op
 * "decode" | "status". Decode takes 2..8 states, 1..32 symbols, 1..64 observations, and integer milli log-scores: startScores per state, transitionScores one row per state, emissionScores one row per state over the symbols. It runs the Viterbi dynamic program and returns the most-likely state path exact (ties break to the lexicographically smallest path), with value the best total milli score, total the observation count, and count the state count. Status replays the last decoded path and score, or empty before any decode. Path carries the decoded states in order.
 * Journaled
 * (`viterbi-decoded` / `viterbi-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, path}`. Queryable outside
 * the run: `agentts viterbi list <runId>
 * [--name NAME] [--json]`. Bad op/states/symbols/observations/scores, unknown observation, ragged transition or emission rows, score rows of the wrong length,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `ViterbiRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ViterbiSpec {
  name?: string;
  op: "decode" | "status";
  states?: string[];
  symbols?: string[];
  observations?: string[];
  startScores?: number[];
  transitionScores?: number[][];
  emissionScores?: number[][];
}
export interface ViterbiResult {
  name: string;
  op: "decode" | "status";
  status: "decoded" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  path: string[];
}
export function viterbi(
  spec: ViterbiSpec,
): ViterbiResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `viterbi spec ${JSON.stringify(spec)} is invalid — write viterbi({ op: "decode", states: ["rain", "sun"], symbols: ["walk"], observations: ["walk"], startScores: [-1200, -800], transitionScores: [[-700, -900], [-1100, -600]], emissionScores: [[-1800], [-400]] })`,
    );
  }
  return trapAndRefreshBoundLocals("viterbi", withTrapSite(toJsonValue(spec, "viterbi arg"), captureTrapSite())) as ViterbiResult;
}


// ------------------------------------------------------- pagerank
/**
 * PageRank trap (PM sequence 2026-12-23o
 * slice 6): durable named add-edge/rank/status, damped iteration to exact milli ranks over a bounded graph, self-edge/unknown node refused named,
 * host-owned and journaled. `pageRank({name?, op, from?, to?, node?, dampingMilli?})` with op
 * "addEdge" | "rank" | "status". AddEdge records a directed edge from->to (at most 256 edges); rank runs damped PageRank iteration (dampingMilli 0..999, default 850; dangling nodes redistribute uniformly) to convergence and returns exact milli ranks as node:milli sorted by milli descending then node, with key the top node and value its milli rank. Status does the same ranking and, given a node, reports that node's milli rank; an unknown node refuses named. Edges carries every edge sorted; total is nodes, count is edges.
 * Journaled
 * (`pagerank-edge-added` / `pagerank-ranked` / `pagerank-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, edges}`. Queryable outside
 * the run: `agentts pagerank list <runId>
 * [--name NAME] [--json]`. Bad op/from/to/node/dampingMilli, self-edge, duplicate edge, unknown node, rank with no edges,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `PageRankRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface PageRankSpec {
  name?: string;
  op: "addEdge" | "rank" | "status";
  from?: string;
  to?: string;
  node?: string;
  dampingMilli?: number;
}
export interface PageRankResult {
  name: string;
  op: "addEdge" | "rank" | "status";
  status: "added" | "ranked" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  edges: string[];
}
export function pageRank(
  spec: PageRankSpec,
): PageRankResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `pageRank spec ${JSON.stringify(spec)} is invalid — write pageRank({ op: "addEdge", from: "alpha", to: "beta" })`,
    );
  }
  return trapAndRefreshBoundLocals("pageRank", withTrapSite(toJsonValue(spec, "pageRank arg"), captureTrapSite())) as PageRankResult;
}


// ------------------------------------------------------- singleflight
/**
 * Singleflight trap (PM sequence 2026-12-23o
 * slice 7): durable named begin/complete/status, concurrent identical calls coalesce to one leader with waiters named exact, duplicate leader/complete-without-begin refused named,
 * host-owned and journaled. `singleflight({name?, op, call?, caller?, result?})` with op
 * "begin" | "complete" | "status". Begin on a call with no flight in progress makes the caller the leader; begin on the same call from another caller joins as a named waiter instead of duplicating the work — items names the waiters sorted, value is the waiter count. Complete by the leader records the result, releases every waiter named, and frees the call so a later begin leads a fresh flight; status reports the flight or the last completed result for a call. Flights carries every in-progress call as call=leader:waiter1,waiter2 sorted, completed carries call=result:leader sorted.
 * Journaled
 * (`singleflight-begun` / `singleflight-waiter-joined` / `singleflight-completed` / `singleflight-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, flights, completed}`. Queryable outside
 * the run: `agentts singleflight list <runId>
 * [--name NAME] [--json]`. Bad op/call/caller/result, duplicate leader or waiter, complete without begin, complete by a non-leader, unknown call,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `SingleflightRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SingleflightSpec {
  name?: string;
  op: "begin" | "complete" | "status";
  call?: string;
  caller?: string;
  result?: string;
}
export interface SingleflightResult {
  name: string;
  op: "begin" | "complete" | "status";
  status: "leader" | "waiter" | "completed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  flights: string[];
  completed: string[];
}
export function singleflight(
  spec: SingleflightSpec,
): SingleflightResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `singleflight spec ${JSON.stringify(spec)} is invalid — write singleflight({ op: "begin", call: "fetch", caller: "ann" })`,
    );
  }
  return trapAndRefreshBoundLocals("singleflight", withTrapSite(toJsonValue(spec, "singleflight arg"), captureTrapSite())) as SingleflightResult;
}

// ------------------------------------------------------- edit-distance
/**
 * Edit-distance trap (PM sequence 2026-12-23p
 * slice 1): durable named add-term/nearest/status, Levenshtein nearest vocabulary terms exact so a mistyped tool/command name is corrected not guessed, duplicate term/nearest-empty refused named,
 * host-owned and journaled. `editDistance({name?, op, term?, query?, limit?})` with op
 * "add-term" | "nearest" | "status". Add-term registers a vocabulary term (bounded 64, sorted); nearest ranks every term by Levenshtein distance to the query, ties broken by term, and returns the best limit (1..16, default 3) as term:distance in items with value the best distance — the correction an agent should apply to a mistyped name, exact and reproducible. Status reports one term or the whole vocabulary. Terms carries the vocabulary sorted, matches carries the last nearest ranking.
 * Journaled
 * (`edit-distance-term-added` / `edit-distance-nearest` / `edit-distance-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, terms, matches}`. Queryable outside
 * the run: `agentts edit-distance list <runId>
 * [--name NAME] [--json]`. Bad op/term/query/limit, duplicate term, nearest over an empty vocabulary, unknown term,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `EditDistanceRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface EditDistanceSpec {
  name?: string;
  op: "add-term" | "nearest" | "status";
  term?: string;
  query?: string;
  limit?: number;
}
export interface EditDistanceResult {
  name: string;
  op: "add-term" | "nearest" | "status";
  status: "added" | "nearest" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  terms: string[];
  matches: string[];
}
export function editDistance(
  spec: EditDistanceSpec,
): EditDistanceResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `editDistance spec ${JSON.stringify(spec)} is invalid — write editDistance({ op: "add-term", term: "deploy" })`,
    );
  }
  return trapAndRefreshBoundLocals("editDistance", withTrapSite(toJsonValue(spec, "editDistance arg"), captureTrapSite())) as EditDistanceResult;
}

// ------------------------------------------------------- interval-scheduling
/**
 * Interval-scheduling trap (PM sequence 2026-12-23p
 * slice 2): durable named add-interval/select/status, greedy-by-finish maximum set of non-overlapping tasks exact so the most work packs into a window, duplicate task/start-not-before-end refused named,
 * host-owned and journaled. `intervalScheduling({name?, op, task?, start?, end?})` with op
 * "add-interval" | "select" | "status". Add-interval registers a task window (bounded 64); select runs greedy-by-finish (earliest end, then start, then task) and returns a maximum-cardinality set of non-overlapping tasks in items with value their total duration — the most work an agent can pack into a window, exact. Status reports one task or every interval. Intervals carries task=start:end sorted by task, selected carries the last selection in finish order.
 * Journaled
 * (`interval-scheduling-interval-added` / `interval-scheduling-selected` / `interval-scheduling-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, intervals, selected}`. Queryable outside
 * the run: `agentts interval-scheduling list <runId>
 * [--name NAME] [--json]`. Bad op/task/start/end, duplicate task, start not before end, select over no intervals, unknown task,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `IntervalSchedulingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface IntervalSchedulingSpec {
  name?: string;
  op: "add-interval" | "select" | "status";
  task?: string;
  start?: number;
  end?: number;
}
export interface IntervalSchedulingResult {
  name: string;
  op: "add-interval" | "select" | "status";
  status: "added" | "selected" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  intervals: string[];
  selected: string[];
}
export function intervalScheduling(
  spec: IntervalSchedulingSpec,
): IntervalSchedulingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `intervalScheduling spec ${JSON.stringify(spec)} is invalid — write intervalScheduling({ op: "add-interval", task: "ann", start: 0, end: 3 })`,
    );
  }
  return trapAndRefreshBoundLocals("intervalScheduling", withTrapSite(toJsonValue(spec, "intervalScheduling arg"), captureTrapSite())) as IntervalSchedulingResult;
}

// ------------------------------------------------------- huffman
/**
 * Huffman trap (PM sequence 2026-12-23p
 * slice 3): durable named add-symbol/build/status, optimal prefix codes over a bounded symbol/frequency table exact with deterministic tie-break, duplicate symbol/build-under-two refused named,
 * host-owned and journaled. `huffman({name?, op, symbol?, freq?})` with op
 * "add-symbol" | "build" | "status". Add-symbol registers a symbol with its frequency (bounded 64); build merges the two lightest nodes repeatedly (ties by smallest symbol in the subtree, then creation order; left branch 0, right 1) and returns the optimal prefix code per symbol as symbol:code in items with value the weighted path length — the cheapest encoding of a token/tool vocabulary, exact. Status reports one symbol or the whole table. Symbols carries symbol:freq sorted by symbol, codes carries the last build sorted by symbol.
 * Journaled
 * (`huffman-symbol-added` / `huffman-built` / `huffman-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, symbols, codes}`. Queryable outside
 * the run: `agentts huffman list <runId>
 * [--name NAME] [--json]`. Bad op/symbol/freq, duplicate symbol, build under two symbols, unknown symbol,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `HuffmanRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface HuffmanSpec {
  name?: string;
  op: "add-symbol" | "build" | "status";
  symbol?: string;
  freq?: number;
}
export interface HuffmanResult {
  name: string;
  op: "add-symbol" | "build" | "status";
  status: "added" | "built" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  symbols: string[];
  codes: string[];
}
export function huffman(
  spec: HuffmanSpec,
): HuffmanResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `huffman spec ${JSON.stringify(spec)} is invalid — write huffman({ op: "add-symbol", symbol: "a", freq: 5 })`,
    );
  }
  return trapAndRefreshBoundLocals("huffman", withTrapSite(toJsonValue(spec, "huffman arg"), captureTrapSite())) as HuffmanResult;
}

// ------------------------------------------------------- kruskal
/**
 * Kruskal trap (PM sequence 2026-12-23p
 * slice 4): durable named add-edge/span/status, minimum spanning tree over a bounded weighted graph exact so every node connects at least total cost, self-edge/duplicate/disconnected refused named,
 * host-owned and journaled. `kruskal({name?, op, from?, to?, weight?, node?})` with op
 * "add-edge" | "span" | "status". Add-edge registers an undirected weighted edge (bounded 128, endpoints canonicalized); span runs Kruskal (edges by weight, then endpoints; union-find) and returns the minimum spanning tree as from-to:weight in items with value its total weight — the cheapest way to connect every node, exact; a disconnected graph refuses named with its component count instead of returning a forest dressed as a tree. Status reports one node's incident edges or the whole graph. Edges carries every edge in weight order, tree carries the last span.
 * Journaled
 * (`kruskal-edge-added` / `kruskal-spanned` / `kruskal-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, edges, tree}`. Queryable outside
 * the run: `agentts kruskal list <runId>
 * [--name NAME] [--json]`. Bad op/from/to/weight/node, self-edge, duplicate edge, span over no edges, disconnected graph, unknown node,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `KruskalRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface KruskalSpec {
  name?: string;
  op: "add-edge" | "span" | "status";
  from?: string;
  to?: string;
  weight?: number;
  node?: string;
}
export interface KruskalResult {
  name: string;
  op: "add-edge" | "span" | "status";
  status: "added" | "spanned" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  edges: string[];
  tree: string[];
}
export function kruskal(
  spec: KruskalSpec,
): KruskalResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `kruskal spec ${JSON.stringify(spec)} is invalid — write kruskal({ op: "add-edge", from: "a", to: "b", weight: 1 })`,
    );
  }
  return trapAndRefreshBoundLocals("kruskal", withTrapSite(toJsonValue(spec, "kruskal arg"), captureTrapSite())) as KruskalResult;
}

// ------------------------------------------------------- k-means
/**
 * K-means trap (PM sequence 2026-12-23p
 * slice 5): durable named add-point/cluster/status, deterministic Lloyd clustering over bounded milli-coordinate points exact so observations group reproducibly, duplicate point/k-over-count refused named,
 * host-owned and journaled. `kMeans({name?, op, point?, x?, y?, k?, iterations?})` with op
 * "add-point" | "cluster" | "status". Add-point registers a milli-coordinate observation (bounded 64); cluster runs Lloyd iteration seeded from the first k points by id (nearest centroid by squared distance, ties to the lower cluster; centroids recomputed as rounded means; an empty cluster keeps its centroid; at most iterations rounds, default 10) and returns cN=cx:cy:members per cluster in items with value the total squared distance — the same observations always group the same way, exact. Status reports one point or every point. Points carries point=x:y sorted by point, clusters carries the last clustering.
 * Journaled
 * (`k-means-point-added` / `k-means-clustered` / `k-means-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, points, clusters}`. Queryable outside
 * the run: `agentts k-means list <runId>
 * [--name NAME] [--json]`. Bad op/point/x/y/k/iterations, duplicate point, cluster over no points, k over the point count, unknown point,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `KMeansRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface KMeansSpec {
  name?: string;
  op: "add-point" | "cluster" | "status";
  point?: string;
  x?: number;
  y?: number;
  k?: number;
  iterations?: number;
}
export interface KMeansResult {
  name: string;
  op: "add-point" | "cluster" | "status";
  status: "added" | "clustered" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  points: string[];
  clusters: string[];
}
export function kMeans(
  spec: KMeansSpec,
): KMeansResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `kMeans spec ${JSON.stringify(spec)} is invalid — write kMeans({ op: "add-point", point: "a", x: 0, y: 0 })`,
    );
  }
  return trapAndRefreshBoundLocals("kMeans", withTrapSite(toJsonValue(spec, "kMeans arg"), captureTrapSite())) as KMeansResult;
}

// ------------------------------------------------------- naive-bayes
/**
 * Naive-Bayes trap (PM sequence 2026-12-23p
 * slice 6): durable named train/classify/status, Laplace-smoothed milli log-scores over labeled feature examples exact so intent classifies from labeled history, duplicate example/classify-untrained refused named,
 * host-owned and journaled. `naiveBayes({name?, op, label?, features?})` with op
 * "train" | "classify" | "status". Train registers a labeled feature example (bounded 128, features canonicalized sorted); classify scores every label by milli log prior plus Laplace-smoothed milli log feature likelihoods (unseen features smoothed, never zero) and returns label:milli in items best-first with key the winning label and value its score — intent classified from the agent's own labeled history, exact. Status reports one label's examples or every example. Examples carries label:feature,feature sorted, scores carries the last classification.
 * Journaled
 * (`naive-bayes-trained` / `naive-bayes-classified` / `naive-bayes-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, examples, scores}`. Queryable outside
 * the run: `agentts naive-bayes list <runId>
 * [--name NAME] [--json]`. Bad op/label/features, duplicate example, classify with no training, unknown label,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `NaiveBayesRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface NaiveBayesSpec {
  name?: string;
  op: "train" | "classify" | "status";
  label?: string;
  features?: string[];
}
export interface NaiveBayesResult {
  name: string;
  op: "train" | "classify" | "status";
  status: "trained" | "classified" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  examples: string[];
  scores: string[];
}
export function naiveBayes(
  spec: NaiveBayesSpec,
): NaiveBayesResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `naiveBayes spec ${JSON.stringify(spec)} is invalid — write naiveBayes({ op: "train", label: "spam", features: ["free", "offer"] })`,
    );
  }
  return trapAndRefreshBoundLocals("naiveBayes", withTrapSite(toJsonValue(spec, "naiveBayes arg"), captureTrapSite())) as NaiveBayesResult;
}

// ------------------------------------------------------- kalman-filter
/**
 * Kalman-filter trap (PM sequence 2026-12-23p
 * slice 7): durable named configure/update/status, scalar milli estimate/covariance tracking exact so a noisy metric is smoothed not chased, reconfigure/update-before-configure refused named,
 * host-owned and journaled. `kalmanFilter({name?, op, estimate?, covariance?, measurement?, processNoise?, measurementNoise?})` with op
 * "configure" | "update" | "status". Configure fixes the milli estimate, covariance, process noise and measurement noise once; update predicts covariance up by the process noise, then corrects the estimate toward the measurement by the Kalman gain covariance/(covariance+measurementNoise), rounding estimate and covariance to milli — a noisy metric smoothed by its own uncertainty instead of chased sample by sample, exact. Status reports the current estimate:covariance or empty before configure. Track carries estimate:covariance:processNoise:measurementNoise, history carries measurement=estimate:covariance per update.
 * Journaled
 * (`kalman-filter-configured` / `kalman-filter-updated` / `kalman-filter-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, track, history}`. Queryable outside
 * the run: `agentts kalman-filter list <runId>
 * [--name NAME] [--json]`. Bad op/estimate/covariance/measurement/processNoise/measurementNoise, reconfigure, update before configure,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `KalmanFilterRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface KalmanFilterSpec {
  name?: string;
  op: "configure" | "update" | "status";
  estimate?: number;
  covariance?: number;
  measurement?: number;
  processNoise?: number;
  measurementNoise?: number;
}
export interface KalmanFilterResult {
  name: string;
  op: "configure" | "update" | "status";
  status: "configured" | "updated" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  track: string[];
  history: string[];
}
export function kalmanFilter(
  spec: KalmanFilterSpec,
): KalmanFilterResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `kalmanFilter spec ${JSON.stringify(spec)} is invalid — write kalmanFilter({ op: "configure", estimate: 0, covariance: 1000, processNoise: 0, measurementNoise: 1000 })`,
    );
  }
  return trapAndRefreshBoundLocals("kalmanFilter", withTrapSite(toJsonValue(spec, "kalmanFilter arg"), captureTrapSite())) as KalmanFilterResult;
}

// ------------------------------------------------------- dijkstra
/**
 * Dijkstra trap (PM sequence 2026-12-23q
 * slice 1): durable named add-edge/route/status, shortest directed path over a bounded weighted graph exact so every hop routes at least total cost, self-edge/duplicate/unknown/unreachable refused named,
 * host-owned and journaled. `dijkstra({name?, op, from?, to?, weight?, source?, target?})` with op
 * "add-edge" | "route" | "status". Add-edge records a directed weighted edge (at most 128); route runs Dijkstra from source to target, ties broken by the lexicographically smaller path, and reports the exact distance and node path — hops routed at least total cost instead of guessed. Status reports the sorted node set or empty. Edges carry from>to:weight, routes carry source>target=distance:path per route.
 * Journaled
 * (`dijkstra-edge-added` / `dijkstra-routed` / `dijkstra-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, edges, routes}`. Queryable outside
 * the run: `agentts dijkstra list <runId>
 * [--name NAME] [--json]`. Bad op/from/to/weight/source/target, self-edge, duplicate edge, unknown endpoint, unreachable target,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `DijkstraRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface DijkstraSpec {
  name?: string;
  op: "add-edge" | "route" | "status";
  from?: string;
  to?: string;
  weight?: number;
  source?: string;
  target?: string;
}
export interface DijkstraResult {
  name: string;
  op: "add-edge" | "route" | "status";
  status: "edge-added" | "routed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  edges: string[];
  routes: string[];
}
export function dijkstra(
  spec: DijkstraSpec,
): DijkstraResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `dijkstra spec ${JSON.stringify(spec)} is invalid — write dijkstra({ op: "add-edge", from: "a", to: "b", weight: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("dijkstra", withTrapSite(toJsonValue(spec, "dijkstra arg"), captureTrapSite())) as DijkstraResult;
}

// ------------------------------------------------------- fenwick-tree
/**
 * Fenwick-tree trap (PM sequence 2026-12-23q
 * slice 2): durable named configure/add/prefix/status, bounded point updates and prefix sums exact so running counters stay queryable without rescanning history, reconfigure/add-before-configure/index-out-of-range refused named,
 * host-owned and journaled. `fenwickTree({name?, op, size?, index?, delta?})` with op
 * "configure" | "add" | "prefix" | "status". Configure fixes the cell count once (1..64); add applies a signed delta to one 1-based cell; prefix reports the exact sum of cells 1..index — running counters queried directly instead of rescanned from history. Status reports the cell values and their total, or empty before configure. Cells carry one value per cell, history carries index+delta per add and prefixIndex=sum per prefix.
 * Journaled
 * (`fenwick-tree-configured` / `fenwick-tree-added` / `fenwick-tree-prefixed` / `fenwick-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, cells, history}`. Queryable outside
 * the run: `agentts fenwick-tree list <runId>
 * [--name NAME] [--json]`. Bad op/size/index/delta, reconfigure, add/prefix before configure, index out of range, zero delta,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `FenwickTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface FenwickTreeSpec {
  name?: string;
  op: "configure" | "add" | "prefix" | "status";
  size?: number;
  index?: number;
  delta?: number;
}
export interface FenwickTreeResult {
  name: string;
  op: "configure" | "add" | "prefix" | "status";
  status: "configured" | "added" | "prefixed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  cells: string[];
  history: string[];
}
export function fenwickTree(
  spec: FenwickTreeSpec,
): FenwickTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `fenwickTree spec ${JSON.stringify(spec)} is invalid — write fenwickTree({ op: "configure", size: 5 })`,
    );
  }
  return trapAndRefreshBoundLocals("fenwickTree", withTrapSite(toJsonValue(spec, "fenwickTree arg"), captureTrapSite())) as FenwickTreeResult;
}

// ------------------------------------------------------- kmp
/**
 * KMP trap (PM sequence 2026-12-23q
 * slice 3): durable named configure/scan/status, Knuth-Morris-Pratt scan reports every pattern offset exact including overlaps so every occurrence is found in one pass, reconfigure/scan-before-configure/bad-charset refused named,
 * host-owned and journaled. `kmp({name?, op, pattern?, text?})` with op
 * "configure" | "scan" | "status". Configure fixes the pattern once (1..64 chars, letters/digits/-/_); scan runs Knuth-Morris-Pratt over the text (1..256 chars, same charset) and reports every match offset exact, overlaps included — every occurrence in one linear pass instead of rescanning per offset. Status reports the pattern or empty before configure. Patterns carry the pattern, scans carry text=offset,offset per scan.
 * Journaled
 * (`kmp-configured` / `kmp-scanned` / `kmp-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, patterns, scans}`. Queryable outside
 * the run: `agentts kmp list <runId>
 * [--name NAME] [--json]`. Bad op/pattern/text, reconfigure, scan before configure, empty or bad-charset pattern/text,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `KmpRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface KmpSpec {
  name?: string;
  op: "configure" | "scan" | "status";
  pattern?: string;
  text?: string;
}
export interface KmpResult {
  name: string;
  op: "configure" | "scan" | "status";
  status: "configured" | "scanned" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  patterns: string[];
  scans: string[];
}
export function kmp(
  spec: KmpSpec,
): KmpResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `kmp spec ${JSON.stringify(spec)} is invalid — write kmp({ op: "configure", pattern: "abab" })`,
    );
  }
  return trapAndRefreshBoundLocals("kmp", withTrapSite(toJsonValue(spec, "kmp arg"), captureTrapSite())) as KmpResult;
}

// ------------------------------------------------------- lcs
/**
 * LCS trap (PM sequence 2026-12-23q
 * slice 4): durable named configure/compute/status, longest common subsequence of two bounded strings exact with deterministic tie-break so two sequences diff by their shared spine, reconfigure/compute-before-configure/bad-charset refused named,
 * host-owned and journaled. `lcs({name?, op, first?, second?})` with op
 * "configure" | "compute" | "status". Configure fixes the two strings once (1..64 chars each, letters/digits/-/_); compute runs the exact dynamic program and reports a longest common subsequence, ties broken by skipping the first string — two plans or sequences diffed by their shared spine instead of eyeballed. Status reports the pair or empty before configure. Pair carries first and second, results carry the subsequence per compute.
 * Journaled
 * (`lcs-configured` / `lcs-computed` / `lcs-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, pair, results}`. Queryable outside
 * the run: `agentts lcs list <runId>
 * [--name NAME] [--json]`. Bad op/first/second, reconfigure, compute before configure, empty or bad-charset strings,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `LcsRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface LcsSpec {
  name?: string;
  op: "configure" | "compute" | "status";
  first?: string;
  second?: string;
}
export interface LcsResult {
  name: string;
  op: "configure" | "compute" | "status";
  status: "configured" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  pair: string[];
  results: string[];
}
export function lcs(
  spec: LcsSpec,
): LcsResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `lcs spec ${JSON.stringify(spec)} is invalid — write lcs({ op: "configure", first: "abcde", second: "ace" })`,
    );
  }
  return trapAndRefreshBoundLocals("lcs", withTrapSite(toJsonValue(spec, "lcs arg"), captureTrapSite())) as LcsResult;
}

// ------------------------------------------------------- convex-hull
/**
 * Convex-hull trap (PM sequence 2026-12-23q
 * slice 5): durable named add-point/hull/status, monotone-chain hull over bounded integer points exact so a point cloud is bounded by its extreme set, duplicate point/coordinates/hull-under-three refused named,
 * host-owned and journaled. `convexHull({name?, op, point?, x?, y?})` with op
 * "add-point" | "hull" | "status". Add-point records a named integer point (at most 64, coordinates -10000..10000); hull runs the monotone chain and reports the extreme points counter-clockwise from the lowest, collinear interior points excluded, with twice the hull area exact — a cloud of observations bounded by its extreme set instead of eyeballed. Status reports the point names or empty. Points carry point:x:y, hulls carry the hull point names per hull.
 * Journaled
 * (`convex-hull-point-added` / `convex-hull-hulled` / `convex-hull-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, points, hulls}`. Queryable outside
 * the run: `agentts convex-hull list <runId>
 * [--name NAME] [--json]`. Bad op/point/x/y, duplicate point, duplicate coordinates, hull under three points,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `ConvexHullRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ConvexHullSpec {
  name?: string;
  op: "add-point" | "hull" | "status";
  point?: string;
  x?: number;
  y?: number;
}
export interface ConvexHullResult {
  name: string;
  op: "add-point" | "hull" | "status";
  status: "point-added" | "hulled" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  points: string[];
  hulls: string[];
}
export function convexHull(
  spec: ConvexHullSpec,
): ConvexHullResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `convexHull spec ${JSON.stringify(spec)} is invalid — write convexHull({ op: "add-point", point: "a", x: 0, y: 0 })`,
    );
  }
  return trapAndRefreshBoundLocals("convexHull", withTrapSite(toJsonValue(spec, "convexHull arg"), captureTrapSite())) as ConvexHullResult;
}

// ------------------------------------------------------- matrix-chain
/**
 * Matrix-chain trap (PM sequence 2026-12-23q
 * slice 6): durable named add-matrix/optimize/status, optimal parenthesization cost over a bounded compatible chain exact so a transform chain runs at least total work, duplicate/incompatible/optimize-under-two refused named,
 * host-owned and journaled. `matrixChain({name?, op, matrix?, rows?, cols?})` with op
 * "add-matrix" | "optimize" | "status". Add-matrix appends a named matrix (at most 16, dimensions 1..1000) whose rows must match the previous matrix's columns; optimize runs the exact dynamic program and reports the least scalar-multiplication cost and its parenthesization, ties broken by the smallest split — a chain of transforms ordered at least total work instead of left-to-right. Status reports the matrices or empty. Matrices carry matrix:rowsxcols, optima carry cost:parenthesization per optimize.
 * Journaled
 * (`matrix-chain-matrix-added` / `matrix-chain-optimized` / `matrix-chain-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, matrices, optima}`. Queryable outside
 * the run: `agentts matrix-chain list <runId>
 * [--name NAME] [--json]`. Bad op/matrix/rows/cols, duplicate matrix, incompatible dimensions, optimize under two matrices,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `MatrixChainRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface MatrixChainSpec {
  name?: string;
  op: "add-matrix" | "optimize" | "status";
  matrix?: string;
  rows?: number;
  cols?: number;
}
export interface MatrixChainResult {
  name: string;
  op: "add-matrix" | "optimize" | "status";
  status: "matrix-added" | "optimized" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  matrices: string[];
  optima: string[];
}
export function matrixChain(
  spec: MatrixChainSpec,
): MatrixChainResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `matrixChain spec ${JSON.stringify(spec)} is invalid — write matrixChain({ op: "add-matrix", matrix: "a", rows: 10, cols: 30 })`,
    );
  }
  return trapAndRefreshBoundLocals("matrixChain", withTrapSite(toJsonValue(spec, "matrixChain arg"), captureTrapSite())) as MatrixChainResult;
}

// ------------------------------------------------------- bipartite-matching
/**
 * Bipartite-matching trap (PM sequence 2026-12-23q
 * slice 7): durable named add-edge/match/status, maximum bipartite matching exact so workers assign to tasks one-to-one at maximum coverage, duplicate edge/match-over-empty refused named,
 * host-owned and journaled. `bipartiteMatching({name?, op, left?, right?})` with op
 * "add-edge" | "match" | "status". Add-edge records a left-right eligibility edge (at most 128); match runs Kuhn's augmenting-path algorithm in deterministic sorted order and reports a maximum matching exact — workers assigned to tasks one-to-one at maximum coverage instead of greedy first-fit stranding a worker. Status reports the edges or empty. Edges carry left>right, matchings carry left=right pairs per match.
 * Journaled
 * (`bipartite-matching-edge-added` / `bipartite-matching-matched` / `bipartite-matching-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, edges, matchings}`. Queryable outside
 * the run: `agentts bipartite-matching list <runId>
 * [--name NAME] [--json]`. Bad op/left/right, duplicate edge, match over empty graph,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `BipartiteMatchingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BipartiteMatchingSpec {
  name?: string;
  op: "add-edge" | "match" | "status";
  left?: string;
  right?: string;
}
export interface BipartiteMatchingResult {
  name: string;
  op: "add-edge" | "match" | "status";
  status: "edge-added" | "matched" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  edges: string[];
  matchings: string[];
}
export function bipartiteMatching(
  spec: BipartiteMatchingSpec,
): BipartiteMatchingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `bipartiteMatching spec ${JSON.stringify(spec)} is invalid — write bipartiteMatching({ op: "add-edge", left: "l1", right: "r1" })`,
    );
  }
  return trapAndRefreshBoundLocals("bipartiteMatching", withTrapSite(toJsonValue(spec, "bipartiteMatching arg"), captureTrapSite())) as BipartiteMatchingResult;
}

// ------------------------------------------------------- bellman-ford
/**
 * Bellman-Ford trap (PM sequence 2026-12-23r
 * slice 1): durable named add-edge/route/status, shortest directed path with negative edges exact so hops that pay back still route at least total cost, negative-cycle/self-edge/duplicate/unknown/unreachable refused named,
 * host-owned and journaled. `bellmanFord({name?, op, from?, to?, weight?})` with op
 * "add-edge" | "route" | "status". Add-edge records a directed weighted edge (at most 128, weight -1000..1000); route runs Bellman-Ford relaxation in deterministic edge order and reports the exact shortest path and distance even when some edges are negative — hops that pay back (cache hits, rebates) still route at least total cost instead of Dijkstra-only positive weights. A negative cycle that can reach the target makes the distance unbounded and refuses named. Status reports the edges or empty. Edges carry from>to:weight, routes carry from>to:distance:path.
 * Journaled
 * (`bellman-ford-edge-added` / `bellman-ford-routed` / `bellman-ford-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, edges, routes}`. Queryable outside
 * the run: `agentts bellman-ford list <runId>
 * [--name NAME] [--json]`. Bad op/from/to/weight, self-edge, duplicate edge, unknown endpoint, unreachable target, negative cycle on route,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `BellmanFordRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BellmanFordSpec {
  name?: string;
  op: "add-edge" | "route" | "status";
  from?: string;
  to?: string;
  weight?: number;
}
export interface BellmanFordResult {
  name: string;
  op: "add-edge" | "route" | "status";
  status: "edge-added" | "routed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  edges: string[];
  routes: string[];
}
export function bellmanFord(
  spec: BellmanFordSpec,
): BellmanFordResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `bellmanFord spec ${JSON.stringify(spec)} is invalid — write bellmanFord({ op: "add-edge", from: "a", to: "b", weight: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("bellmanFord", withTrapSite(toJsonValue(spec, "bellmanFord arg"), captureTrapSite())) as BellmanFordResult;
}

// ------------------------------------------------------- segment-tree
/**
 * Segment-tree trap (PM sequence 2026-12-23r
 * slice 2): durable named configure/update/range/status, bounded point updates and range sum/min/max exact so any window aggregate answers in log time instead of rescanning history, reconfigure/update-or-range-before-configure/out-of-bounds refused named,
 * host-owned and journaled. `segmentTree({name?, op, size?, index?, value?, lo?, hi?})` with op
 * "configure" | "update" | "range" | "status". Configure fixes the size once (1..64 cells, zeroed); update sets one cell (1-based index, value -1000000..1000000); range builds a segment tree over the cells and reports the exact sum, minimum, and maximum over any 1-based inclusive window in log time instead of rescanning history. Status reports the cells and their total or empty. Cells carry values in index order, queries carry lo-hi:sum/min/max per range.
 * Journaled
 * (`segment-tree-configured` / `segment-tree-updated` / `segment-tree-ranged` / `segment-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, cells, queries}`. Queryable outside
 * the run: `agentts segment-tree list <runId>
 * [--name NAME] [--json]`. Bad op/size/index/value/lo/hi, reconfigure, update or range before configure, index or range out of bounds,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `SegmentTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SegmentTreeSpec {
  name?: string;
  op: "configure" | "update" | "range" | "status";
  size?: number;
  index?: number;
  value?: number;
  lo?: number;
  hi?: number;
}
export interface SegmentTreeResult {
  name: string;
  op: "configure" | "update" | "range" | "status";
  status: "configured" | "updated" | "ranged" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  cells: string[];
  queries: string[];
}
export function segmentTree(
  spec: SegmentTreeSpec,
): SegmentTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `segmentTree spec ${JSON.stringify(spec)} is invalid — write segmentTree({ op: "configure", size: 5 })`,
    );
  }
  return trapAndRefreshBoundLocals("segmentTree", withTrapSite(toJsonValue(spec, "segmentTree arg"), captureTrapSite())) as SegmentTreeResult;
}

// ------------------------------------------------------- rabin-karp
/**
 * Rabin-Karp trap (PM sequence 2026-12-23r
 * slice 3): durable named configure/scan/status, rolling-hash scan reports every pattern offset exact including overlaps with hash collisions verified not reported so every occurrence is found with a rolling window, reconfigure/scan-before-configure/bad-charset refused named,
 * host-owned and journaled. `rabinKarp({name?, op, pattern?, text?})` with op
 * "configure" | "scan" | "status". Configure fixes the pattern once (1..64 chars, [A-Za-z0-9_-]); scan rolls a base-31 mod-101 hash over the text (1..256 chars) and reports every offset where the pattern occurs exact, including overlaps — hash-equal windows are verified character by character, so a collision is never reported as a match. Status reports the pattern or empty. Patterns carry the configured pattern, scans carry text=offsets per scan.
 * Journaled
 * (`rabin-karp-configured` / `rabin-karp-scanned` / `rabin-karp-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, patterns, scans}`. Queryable outside
 * the run: `agentts rabin-karp list <runId>
 * [--name NAME] [--json]`. Bad op/pattern/text, reconfigure, scan before configure, empty or bad-charset pattern/text,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `RabinKarpRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface RabinKarpSpec {
  name?: string;
  op: "configure" | "scan" | "status";
  pattern?: string;
  text?: string;
}
export interface RabinKarpResult {
  name: string;
  op: "configure" | "scan" | "status";
  status: "configured" | "scanned" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  patterns: string[];
  scans: string[];
}
export function rabinKarp(
  spec: RabinKarpSpec,
): RabinKarpResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `rabinKarp spec ${JSON.stringify(spec)} is invalid — write rabinKarp({ op: "configure", pattern: "ana" })`,
    );
  }
  return trapAndRefreshBoundLocals("rabinKarp", withTrapSite(toJsonValue(spec, "rabinKarp arg"), captureTrapSite())) as RabinKarpResult;
}

// ------------------------------------------------------- suffix-array
/**
 * Suffix-array trap (PM sequence 2026-12-23r
 * slice 4): durable named configure/search/status, suffix array and LCP exact for a bounded string with substring occurrence offsets exact so a corpus is indexed once and every substring hit is found, reconfigure/search-before-configure/bad-charset refused named,
 * host-owned and journaled. `suffixArray({name?, op, text?, pattern?})` with op
 * "configure" | "search" | "status". Configure fixes the text once (1..64 chars, [A-Za-z0-9_-]) and reports its suffix array and Kasai LCP array exact; search binary-searches the suffix array and reports every offset where the pattern occurs exact, ascending. Status reports the suffix array and LCP or empty. Suffixes carry the suffixes in suffix-array order, searches carry pattern=offsets per search; configure/status items carry sa=<indices> and lcp=<lengths>.
 * Journaled
 * (`suffix-array-configured` / `suffix-array-searched` / `suffix-array-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, suffixes, searches}`. Queryable outside
 * the run: `agentts suffix-array list <runId>
 * [--name NAME] [--json]`. Bad op/text/pattern, reconfigure, search before configure, empty or bad-charset text/pattern,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `SuffixArrayRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SuffixArraySpec {
  name?: string;
  op: "configure" | "search" | "status";
  text?: string;
  pattern?: string;
}
export interface SuffixArrayResult {
  name: string;
  op: "configure" | "search" | "status";
  status: "configured" | "searched" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  suffixes: string[];
  searches: string[];
}
export function suffixArray(
  spec: SuffixArraySpec,
): SuffixArrayResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `suffixArray spec ${JSON.stringify(spec)} is invalid — write suffixArray({ op: "configure", text: "banana" })`,
    );
  }
  return trapAndRefreshBoundLocals("suffixArray", withTrapSite(toJsonValue(spec, "suffixArray arg"), captureTrapSite())) as SuffixArrayResult;
}

// ------------------------------------------------------- tarjan-scc
/**
 * Tarjan-SCC trap (PM sequence 2026-12-23r
 * slice 5): durable named add-edge/components/status, strongly connected components exact in deterministic order so mutually-reachable clusters in a dependency graph are found instead of guessed, self-edge/duplicate/components-over-empty refused named,
 * host-owned and journaled. `tarjanScc({name?, op, from?, to?})` with op
 * "add-edge" | "components" | "status". Add-edge records a directed edge (at most 128); components runs Tarjan's algorithm over the graph and reports the strongly connected components exact — each component sorted, components ordered by first member — so mutually-reachable clusters (deadlock and cycle groups) in a dependency graph are found instead of guessed. Status reports the edges or empty. Edges carry from>to, components carry member+member per component.
 * Journaled
 * (`tarjan-scc-edge-added` / `tarjan-scc-componented` / `tarjan-scc-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, edges, components}`. Queryable outside
 * the run: `agentts tarjan-scc list <runId>
 * [--name NAME] [--json]`. Bad op/from/to, self-edge, duplicate edge, components over empty graph,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `TarjanSccRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface TarjanSccSpec {
  name?: string;
  op: "add-edge" | "components" | "status";
  from?: string;
  to?: string;
}
export interface TarjanSccResult {
  name: string;
  op: "add-edge" | "components" | "status";
  status: "edge-added" | "componented" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  edges: string[];
  components: string[];
}
export function tarjanScc(
  spec: TarjanSccSpec,
): TarjanSccResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `tarjanScc spec ${JSON.stringify(spec)} is invalid — write tarjanScc({ op: "add-edge", from: "a", to: "b" })`,
    );
  }
  return trapAndRefreshBoundLocals("tarjanScc", withTrapSite(toJsonValue(spec, "tarjanScc arg"), captureTrapSite())) as TarjanSccResult;
}

// ------------------------------------------------------- max-flow
/**
 * Max-flow trap (PM sequence 2026-12-23r
 * slice 6): durable named add-edge/flow/status, maximum source-sink flow exact deterministic (Edmonds-Karp) with min-cut capacity equal to flow so a pipeline saturates at its true bottleneck, self-edge/duplicate/unknown/same-source-sink refused named,
 * host-owned and journaled. `maxFlow({name?, op, from?, to?, capacity?, source?, sink?})` with op
 * "add-edge" | "flow" | "status". Add-edge records a directed capacitated edge (at most 128, capacity 1..1000000); flow runs Edmonds-Karp augmenting paths in deterministic sorted order and reports the exact maximum source-sink flow plus the residual-reachable min-cut whose capacity equals the flow — a pipeline or network saturates at its true bottleneck instead of a guessed throttle. Status reports the edges or empty. Edges carry from>to:capacity, flows carry source>sink:flow:cut, flow items carry flow=/cut=/reachable=.
 * Journaled
 * (`max-flow-edge-added` / `max-flow-flowed` / `max-flow-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, edges, flows}`. Queryable outside
 * the run: `agentts max-flow list <runId>
 * [--name NAME] [--json]`. Bad op/from/to/capacity/source/sink, self-edge, duplicate edge, unknown source/sink, same source and sink,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `MaxFlowRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface MaxFlowSpec {
  name?: string;
  op: "add-edge" | "flow" | "status";
  from?: string;
  to?: string;
  capacity?: number;
  source?: string;
  sink?: string;
}
export interface MaxFlowResult {
  name: string;
  op: "add-edge" | "flow" | "status";
  status: "edge-added" | "flowed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  edges: string[];
  flows: string[];
}
export function maxFlow(
  spec: MaxFlowSpec,
): MaxFlowResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `maxFlow spec ${JSON.stringify(spec)} is invalid — write maxFlow({ op: "add-edge", from: "s", to: "a", capacity: 10 })`,
    );
  }
  return trapAndRefreshBoundLocals("maxFlow", withTrapSite(toJsonValue(spec, "maxFlow arg"), captureTrapSite())) as MaxFlowResult;
}

// ------------------------------------------------------- assignment
/**
 * Assignment trap (PM sequence 2026-12-23r
 * slice 7): durable named add-cost/assign/status, minimum-cost perfect assignment exact deterministic (bounded exact DP over subsets) so workers assign to tasks at least total cost instead of greedy, duplicate-cell/assign-over-empty/incomplete-matrix refused named,
 * host-owned and journaled. `assignment({name?, op, worker?, task?, cost?})` with op
 * "add-cost" | "assign" | "status". Add-cost records one worker-task cost cell (at most 64 cells, cost 0..1000000); assign runs an exact DP over task subsets in deterministic sorted order and reports the minimum-cost perfect assignment — workers assigned to tasks one-to-one at least total cost instead of greedy cheapest-first stranding a worker on an expensive task. At most 8 workers/tasks. Status reports the cost cells or empty. Costs carry worker>task:cost, assignments carry worker=task pairs per assign.
 * Journaled
 * (`assignment-cost-added` / `assignment-assigned` / `assignment-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, costs, assignments}`. Queryable outside
 * the run: `agentts assignment list <runId>
 * [--name NAME] [--json]`. Bad op/worker/task/cost, duplicate cell, assign over empty matrix, incomplete matrix,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `AssignmentRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface AssignmentSpec {
  name?: string;
  op: "add-cost" | "assign" | "status";
  worker?: string;
  task?: string;
  cost?: number;
}
export interface AssignmentResult {
  name: string;
  op: "add-cost" | "assign" | "status";
  status: "cost-added" | "assigned" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  costs: string[];
  assignments: string[];
}
export function assignment(
  spec: AssignmentSpec,
): AssignmentResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `assignment spec ${JSON.stringify(spec)} is invalid — write assignment({ op: "add-cost", worker: "w1", task: "t1", cost: 4 })`,
    );
  }
  return trapAndRefreshBoundLocals("assignment", withTrapSite(toJsonValue(spec, "assignment arg"), captureTrapSite())) as AssignmentResult;
}

// ------------------------------------------------------- floyd-warshall
/**
 * FloydWarshall trap (PM sequence 2026-12-23s
 * slice 1): durable named add-edge/all-pairs/status, all-pairs shortest paths + next-hop exact deterministic so an agent plans multi-hop routing from any start instead of re-running single-source searches, negative cycle / self-edge / duplicate / unknown refused named,
 * host-owned and journaled. `floydWarshall({name?, op, from?, to?, weight?})` with op
 * "add-edge" | "all-pairs" | "status". Add-edge records one directed weighted edge (at most 64 edges, at most 16 nodes, weight integer -1000000..1000000); all-pairs runs Floyd-Warshall in deterministic sorted node order and reports every ordered pair as from>to=distance/next-hop (inf/- when unreachable), value the sum of finite distances, or with both from and to just that pair. Status reports the edges or empty. Edges carry from>to:weight, all-pairs history carries the pair items.
 * Journaled
 * (`floyd-warshall-edge-added` / `floyd-warshall-all-pairs` / `floyd-warshall-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, edges, routes}`. Queryable outside
 * the run: `agentts floyd-warshall list <runId>
 * [--name NAME] [--json]`. Bad op/from/to/weight, self-edge, duplicate edge, all-pairs over empty graph, unknown node, unreachable pair, negative cycle,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `FloydWarshallRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface FloydWarshallSpec {
  name?: string;
  op: "add-edge" | "all-pairs" | "status";
  from?: string;
  to?: string;
  weight?: number;
}
export interface FloydWarshallResult {
  name: string;
  op: "add-edge" | "all-pairs" | "status";
  status: "edge-added" | "all-pairs" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  edges: string[];
  routes: string[];
}
export function floydWarshall(
  spec: FloydWarshallSpec,
): FloydWarshallResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `floydWarshall spec ${JSON.stringify(spec)} is invalid — write floydWarshall({ op: "add-edge", from: "a", to: "b", weight: 3 })`,
    );
  }
  return trapAndRefreshBoundLocals("floydWarshall", withTrapSite(toJsonValue(spec, "floydWarshall arg"), captureTrapSite())) as FloydWarshallResult;
}

// ------------------------------------------------------- welford
/**
 * Welford trap (PM sequence 2026-12-23s
 * slice 2): durable named observe/stats/status, online count/mean/variance exact deterministic so an agent tracks metric drift in O(1) memory instead of storing every sample, non-finite / stats-over-empty refused named,
 * host-owned and journaled. `welford({name?, op, value?})` with op
 * "observe" | "stats" | "status". Observe folds one finite value (abs at most 1000000000, at most 1000000 observations) into a single O(1) Welford aggregate (count, mean, M2, min, max) — no sample list is kept; stats reports count/mean/population variance/sample variance/stddev/min/max exact to 6 decimal places, value the mean. Status reports the aggregate or empty. The aggregate carries n=,mean=,m2=,min=,max=, stats history carries the summary items.
 * Journaled
 * (`welford-observed` / `welford-stats` / `welford-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, aggregate, summaries}`. Queryable outside
 * the run: `agentts welford list <runId>
 * [--name NAME] [--json]`. Bad op/value (non-finite or out of range), stats over empty,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `WelfordRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface WelfordSpec {
  name?: string;
  op: "observe" | "stats" | "status";
  value?: number;
}
export interface WelfordResult {
  name: string;
  op: "observe" | "stats" | "status";
  status: "observed" | "stats" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  aggregate: string[];
  summaries: string[];
}
export function welford(
  spec: WelfordSpec,
): WelfordResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `welford spec ${JSON.stringify(spec)} is invalid — write welford({ op: "observe", value: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("welford", withTrapSite(toJsonValue(spec, "welford arg"), captureTrapSite())) as WelfordResult;
}

// ------------------------------------------------------- linear-regression
/**
 * LinearRegression trap (PM sequence 2026-12-23s
 * slice 3): durable named add-point/fit/predict/status, least-squares slope/intercept/R² exact deterministic so an agent forecasts trend/cost from observations instead of eyeballing, degenerate x-variance / predict-before-fit / duplicate point refused named,
 * host-owned and journaled. `linearRegression({name?, op, x?, y?})` with op
 * "add-point" | "fit" | "predict" | "status". Add-point records one observation (at most 256 points, x/y finite abs at most 1000000, duplicate points refused); fit runs ordinary least squares exact to 6 decimal places and reports slope/intercept/r2/count, value the slope; predict applies the most recent fit (points added after a fit do not change it until the next fit) and reports x=/y=. Status reports the points or empty. Points carry x,y, fits carry slope=,intercept=,r2=,count=.
 * Journaled
 * (`linear-regression-point-added` / `linear-regression-fitted` / `linear-regression-predicted` / `linear-regression-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, points, fits}`. Queryable outside
 * the run: `agentts linear-regression list <runId>
 * [--name NAME] [--json]`. Bad op/x/y, duplicate point, fit over fewer than two points, degenerate x-variance, predict before fit,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `LinearRegressionRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface LinearRegressionSpec {
  name?: string;
  op: "add-point" | "fit" | "predict" | "status";
  x?: number;
  y?: number;
}
export interface LinearRegressionResult {
  name: string;
  op: "add-point" | "fit" | "predict" | "status";
  status: "point-added" | "fitted" | "predicted" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  points: string[];
  fits: string[];
}
export function linearRegression(
  spec: LinearRegressionSpec,
): LinearRegressionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `linearRegression spec ${JSON.stringify(spec)} is invalid — write linearRegression({ op: "add-point", x: 0, y: 1 })`,
    );
  }
  return trapAndRefreshBoundLocals("linearRegression", withTrapSite(toJsonValue(spec, "linearRegression arg"), captureTrapSite())) as LinearRegressionResult;
}

// ------------------------------------------------------- decision-tree
/**
 * DecisionTree trap (PM sequence 2026-12-23s
 * slice 4): durable named add-example/train/classify/status, ID3 entropy split exact deterministic bounded depth so an agent learns an interpretable routing/classification rule from labelled cases, inconsistent labels / classify-before-train / unknown feature value refused named,
 * host-owned and journaled. `decisionTree({name?, op, features?, label?})` with op
 * "add-example" | "train" | "classify" | "status". Add-example records one labelled case (at most 64 examples, 1..8 features as key=value strings, same feature keys on every example); train builds an ID3 tree by maximum information gain (entropy, ties by sorted feature name, values in sorted order, depth at most 4, majority leaf ties by sorted label) and reports leaf rules path=>label, value the leaf count; classify walks the most recent trained tree and reports label=/path=. Status reports the examples or empty. Examples carry sorted key=value features=>label, trees carry the exact tree JSON.
 * Journaled
 * (`decision-tree-example-added` / `decision-tree-trained` / `decision-tree-classified` / `decision-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, examples, trees}`. Queryable outside
 * the run: `agentts decision-tree list <runId>
 * [--name NAME] [--json]`. Bad op/features/label, train over empty, inconsistent labels, inconsistent feature keys, classify before train, unknown feature value, missing feature,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `DecisionTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface DecisionTreeSpec {
  name?: string;
  op: "add-example" | "train" | "classify" | "status";
  features?: string[];
  label?: string;
}
export interface DecisionTreeResult {
  name: string;
  op: "add-example" | "train" | "classify" | "status";
  status: "example-added" | "trained" | "classified" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  examples: string[];
  trees: string[];
}
export function decisionTree(
  spec: DecisionTreeSpec,
): DecisionTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `decisionTree spec ${JSON.stringify(spec)} is invalid — write decisionTree({ op: "add-example", features: ["color=red"], label: "yes" })`,
    );
  }
  return trapAndRefreshBoundLocals("decisionTree", withTrapSite(toJsonValue(spec, "decisionTree arg"), captureTrapSite())) as DecisionTreeResult;
}

// ------------------------------------------------------- min-cost-flow
/**
 * MinCostFlow trap (PM sequence 2026-12-23s
 * slice 5): durable named add-edge/flow/status, minimum-cost flow of requested amount exact deterministic (successive shortest augmenting path) so an agent saturates a pipeline at least total cost, infeasible amount / self-edge / duplicate / unknown / same-source-sink refused named,
 * host-owned and journaled. `minCostFlow({name?, op, from?, to?, capacity?, cost?, source?, sink?, amount?})` with op
 * "add-edge" | "flow" | "status". Add-edge records one directed edge (at most 128 edges, at most 32 nodes, capacity integer 1..1000000, cost integer 0..1000000 per unit); flow sends exactly the requested amount (integer 1..1000000) from source to sink at minimum total cost by successive shortest augmenting paths (Bellman-Ford on the residual graph in deterministic sorted edge order) and reports per-edge flow from>to=flow/capacity@cost for used edges, value the total cost. Status reports the edges or empty. Edges carry from>to:capacity@cost, flows carry source>sink:amount:cost.
 * Journaled
 * (`min-cost-flow-edge-added` / `min-cost-flow-flowed` / `min-cost-flow-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, edges, flows}`. Queryable outside
 * the run: `agentts min-cost-flow list <runId>
 * [--name NAME] [--json]`. Bad op/from/to/capacity/cost/source/sink/amount, self-edge, duplicate edge, unknown source/sink, same source and sink, infeasible amount,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `MinCostFlowRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface MinCostFlowSpec {
  name?: string;
  op: "add-edge" | "flow" | "status";
  from?: string;
  to?: string;
  capacity?: number;
  cost?: number;
  source?: string;
  sink?: string;
  amount?: number;
}
export interface MinCostFlowResult {
  name: string;
  op: "add-edge" | "flow" | "status";
  status: "edge-added" | "flowed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  edges: string[];
  flows: string[];
}
export function minCostFlow(
  spec: MinCostFlowSpec,
): MinCostFlowResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `minCostFlow spec ${JSON.stringify(spec)} is invalid — write minCostFlow({ op: "add-edge", from: "s", to: "a", capacity: 2, cost: 1 })`,
    );
  }
  return trapAndRefreshBoundLocals("minCostFlow", withTrapSite(toJsonValue(spec, "minCostFlow arg"), captureTrapSite())) as MinCostFlowResult;
}

// ------------------------------------------------------- longest-increasing-subsequence
/**
 * LongestIncreasingSubsequence trap (PM sequence 2026-12-23s
 * slice 6): durable named configure/lis/status, LIS length + one exact deterministic subsequence (patience/tails with reconstruction) so an agent finds the longest improving run in a metric sequence, reconfigure / before-configure / empty refused named,
 * host-owned and journaled. `longestIncreasingSubsequence({name?, op, values?})` with op
 * "configure" | "lis" | "status". Configure fixes the sequence once (1..128 integers, each -1000000..1000000); lis computes the strictly longest increasing subsequence by patience sorting (tails with predecessor reconstruction, lower-bound replacement) and reports its length as value and the subsequence values as items — deterministic for ties by that algorithm. Status reports the sequence or empty. The sequence carries its values comma-joined, lis history carries each subsequence comma-joined.
 * Journaled
 * (`longest-increasing-subsequence-configured` / `longest-increasing-subsequence-lis` / `longest-increasing-subsequence-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, sequence, subsequences}`. Queryable outside
 * the run: `agentts longest-increasing-subsequence list <runId>
 * [--name NAME] [--json]`. Bad op/values, empty sequence, reconfigure, lis before configure,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `LongestIncreasingSubsequenceRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface LongestIncreasingSubsequenceSpec {
  name?: string;
  op: "configure" | "lis" | "status";
  values?: number[];
}
export interface LongestIncreasingSubsequenceResult {
  name: string;
  op: "configure" | "lis" | "status";
  status: "configured" | "lis" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  sequence: string[];
  subsequences: string[];
}
export function longestIncreasingSubsequence(
  spec: LongestIncreasingSubsequenceSpec,
): LongestIncreasingSubsequenceResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `longestIncreasingSubsequence spec ${JSON.stringify(spec)} is invalid — write longestIncreasingSubsequence({ op: "configure", values: [3, 1, 2] })`,
    );
  }
  return trapAndRefreshBoundLocals("longestIncreasingSubsequence", withTrapSite(toJsonValue(spec, "longestIncreasingSubsequence arg"), captureTrapSite())) as LongestIncreasingSubsequenceResult;
}

// ------------------------------------------------------- closest-pair
/**
 * ClosestPair trap (PM sequence 2026-12-23s
 * slice 7): durable named add-point/closest/status, closest pair exact deterministic bounded points so an agent finds nearest duplicates/collisions in embedding/coordinate sets, duplicate point / closest-over-<2 refused named,
 * host-owned and journaled. `closestPair({name?, op, id?, x?, y?})` with op
 * "add-point" | "closest" | "status". Add-point records one named point (at most 128 points, x/y finite abs at most 1000000, duplicate ids and duplicate coordinates refused); closest finds the exact closest pair by bounded exhaustive comparison (ties by sorted id pair) and reports items pair=/distance= exact to 6 decimal places, value the distance. Status reports the points or empty. Points carry id=x,y, closest history carries id~id:distance.
 * Journaled
 * (`closest-pair-point-added` / `closest-pair-closest` / `closest-pair-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, points, pairs}`. Queryable outside
 * the run: `agentts closest-pair list <runId>
 * [--name NAME] [--json]`. Bad op/id/x/y, duplicate point, duplicate id, closest over fewer than two points,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `ClosestPairRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ClosestPairSpec {
  name?: string;
  op: "add-point" | "closest" | "status";
  id?: string;
  x?: number;
  y?: number;
}
export interface ClosestPairResult {
  name: string;
  op: "add-point" | "closest" | "status";
  status: "point-added" | "closest" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  points: string[];
  pairs: string[];
}
export function closestPair(
  spec: ClosestPairSpec,
): ClosestPairResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `closestPair spec ${JSON.stringify(spec)} is invalid — write closestPair({ op: "add-point", id: "a", x: 0, y: 0 })`,
    );
  }
  return trapAndRefreshBoundLocals("closestPair", withTrapSite(toJsonValue(spec, "closestPair arg"), captureTrapSite())) as ClosestPairResult;
}

// ------------------------------------------------------- traveling-salesman
/**
 * TravelingSalesman trap (PM sequence 2026-12-23t
 * slice 1): durable named configure/tour/status, exact optimal tour (bounded permutation search, lexicographic tie-break) so an agent routes visits at provably least total distance instead of greedy nearest-neighbour, reconfigure / tour-before-configure / asymmetric distances / duplicate city refused named,
 * host-owned and journaled. `travelingSalesman({name?, op, cities?, distances?})` with op
 * "configure" | "tour" | "status". Configure records 2 to 10 unique cities with a flat row-major symmetric distance matrix (zero diagonal, positive off-diagonal integers at most 1000000; asymmetric or duplicate-city matrices refused); tour finds the exact least-cost round trip from the first city by bounded exhaustive permutation (ties by lexicographic city sequence) and reports items tour=/cost=, value the cost. Status reports the city rows or empty. Cities carry city:row, tour history carries tour:cost.
 * Journaled
 * (`traveling-salesman-configured` / `traveling-salesman-tour` / `traveling-salesman-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, cities, tours}`. Queryable outside
 * the run: `agentts traveling-salesman list <runId>
 * [--name NAME] [--json]`. Bad op/cities/distances, reconfigure, tour before configure, asymmetric distances, duplicate city,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `TravelingSalesmanRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface TravelingSalesmanSpec {
  name?: string;
  op: "configure" | "tour" | "status";
  cities?: string[];
  distances?: number[];
}
export interface TravelingSalesmanResult {
  name: string;
  op: "configure" | "tour" | "status";
  status: "configured" | "tour" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  cities: string[];
  tours: string[];
}
export function travelingSalesman(
  spec: TravelingSalesmanSpec,
): TravelingSalesmanResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `travelingSalesman spec ${JSON.stringify(spec)} is invalid — write travelingSalesman({ op: "configure", cities: ["a", "b"], distances: [0, 1, 1, 0] })`,
    );
  }
  return trapAndRefreshBoundLocals("travelingSalesman", withTrapSite(toJsonValue(spec, "travelingSalesman arg"), captureTrapSite())) as TravelingSalesmanResult;
}

// ------------------------------------------------------- k-nearest-neighbors
/**
 * KNearestNeighbors trap (PM sequence 2026-12-23t
 * slice 2): durable named add-example/classify/status, exact k-NN vote with deterministic neighbour order so an agent classifies a case from labelled precedents instead of guessing, duplicate id / classify-over-empty / k-exceeds-examples refused named,
 * host-owned and journaled. `kNearestNeighbors({name?, op, id?, label?, x?, y?, k?})` with op
 * "add-example" | "classify" | "status". Add-example records one labelled point (at most 128 examples, x/y finite abs at most 1000000, duplicate ids refused); classify takes x/y/k, orders examples by distance then id, and reports items label=/votes=/neighbors= for the exact majority vote (ties by sorted label), value the winning votes. Status reports the examples or empty. Examples carry id=label:x,y, classification history carries x,y->label.
 * Journaled
 * (`k-nearest-neighbors-example-added` / `k-nearest-neighbors-classified` / `k-nearest-neighbors-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, examples, classifications}`. Queryable outside
 * the run: `agentts k-nearest-neighbors list <runId>
 * [--name NAME] [--json]`. Bad op/id/label/x/y/k, duplicate id, classify over no examples, k exceeds examples,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `KNearestNeighborsRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface KNearestNeighborsSpec {
  name?: string;
  op: "add-example" | "classify" | "status";
  id?: string;
  label?: string;
  x?: number;
  y?: number;
  k?: number;
}
export interface KNearestNeighborsResult {
  name: string;
  op: "add-example" | "classify" | "status";
  status: "example-added" | "classified" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  examples: string[];
  classifications: string[];
}
export function kNearestNeighbors(
  spec: KNearestNeighborsSpec,
): KNearestNeighborsResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `kNearestNeighbors spec ${JSON.stringify(spec)} is invalid — write kNearestNeighbors({ op: "add-example", id: "a", label: "red", x: 0, y: 0 })`,
    );
  }
  return trapAndRefreshBoundLocals("kNearestNeighbors", withTrapSite(toJsonValue(spec, "kNearestNeighbors arg"), captureTrapSite())) as KNearestNeighborsResult;
}

// ------------------------------------------------------- dbscan
/**
 * Dbscan trap (PM sequence 2026-12-23t
 * slice 3): durable named add-point/cluster/status, density clustering exact deterministic bounded points so an agent finds dense groups and noise in coordinate/embedding sets instead of eyeballing, duplicate point / cluster-over-empty / bad eps/minPts refused named,
 * host-owned and journaled. `dbscan({name?, op, id?, x?, y?, eps?, minPts?})` with op
 * "add-point" | "cluster" | "status". Add-point records one named point (at most 128 points, x/y finite abs at most 1000000, duplicate ids and duplicate coordinates refused); cluster takes eps/minPts and runs exact DBSCAN in sorted-id order (core points expand through density-reachable neighbours), reporting items clusterN=/noise=, value the cluster count. Status reports the points or empty. Points carry id=x,y, clustering history carries eps:minPts:clusters.
 * Journaled
 * (`dbscan-point-added` / `dbscan-clustered` / `dbscan-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, points, clusterings}`. Queryable outside
 * the run: `agentts dbscan list <runId>
 * [--name NAME] [--json]`. Bad op/id/x/y/eps/minPts, duplicate point, duplicate id, cluster over no points,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `DbscanRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface DbscanSpec {
  name?: string;
  op: "add-point" | "cluster" | "status";
  id?: string;
  x?: number;
  y?: number;
  eps?: number;
  minPts?: number;
}
export interface DbscanResult {
  name: string;
  op: "add-point" | "cluster" | "status";
  status: "point-added" | "clustered" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  points: string[];
  clusterings: string[];
}
export function dbscan(
  spec: DbscanSpec,
): DbscanResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `dbscan spec ${JSON.stringify(spec)} is invalid — write dbscan({ op: "add-point", id: "a", x: 0, y: 0 })`,
    );
  }
  return trapAndRefreshBoundLocals("dbscan", withTrapSite(toJsonValue(spec, "dbscan arg"), captureTrapSite())) as DbscanResult;
}

// ------------------------------------------------------- exponential-smoothing
/**
 * ExponentialSmoothing trap (PM sequence 2026-12-23t
 * slice 4): durable named observe/forecast/status, single exponential smoothing level+flat forecast exact deterministic so an agent forecasts a metric next values with recency weighting instead of a flat average, forecast-over-empty / bad alpha/horizon refused named,
 * host-owned and journaled. `exponentialSmoothing({name?, op, value?, alpha?, horizon?})` with op
 * "observe" | "forecast" | "status". Observe appends one finite value (at most 1024 observations, abs at most 1000000); forecast takes alpha in (0,1] and horizon 1..64, folds observations into the exact smoothed level (first observation seeds it), and reports items level=/forecast= as the flat horizon forecast, value the level. Status reports the observations or empty. Observations carry the raw values, forecast history carries alpha:horizon:level.
 * Journaled
 * (`exponential-smoothing-observed` / `exponential-smoothing-forecast` / `exponential-smoothing-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, observations, forecasts}`. Queryable outside
 * the run: `agentts exponential-smoothing list <runId>
 * [--name NAME] [--json]`. Bad op/value/alpha/horizon, forecast over no observations,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `ExponentialSmoothingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ExponentialSmoothingSpec {
  name?: string;
  op: "observe" | "forecast" | "status";
  value?: number;
  alpha?: number;
  horizon?: number;
}
export interface ExponentialSmoothingResult {
  name: string;
  op: "observe" | "forecast" | "status";
  status: "observed" | "forecast" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  observations: string[];
  forecasts: string[];
}
export function exponentialSmoothing(
  spec: ExponentialSmoothingSpec,
): ExponentialSmoothingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `exponentialSmoothing spec ${JSON.stringify(spec)} is invalid — write exponentialSmoothing({ op: "observe", value: 10 })`,
    );
  }
  return trapAndRefreshBoundLocals("exponentialSmoothing", withTrapSite(toJsonValue(spec, "exponentialSmoothing arg"), captureTrapSite())) as ExponentialSmoothingResult;
}

// ------------------------------------------------------- markov-chain
/**
 * MarkovChain trap (PM sequence 2026-12-23t
 * slice 5): durable named add-transition/predict/status, n-step state distribution exact deterministic so an agent predicts where a stateful process lands instead of assuming it stays put, duplicate transition / unknown state / predict-over-empty refused named,
 * host-owned and journaled. `markovChain({name?, op, from?, to?, count?, state?, steps?})` with op
 * "add-transition" | "predict" | "status". Add-transition records one weighted directed transition (count integer 1..1000000, at most 256 transitions, duplicate from>to refused, self-transitions allowed); predict takes a state with outgoing transitions and steps 1..64 and iterates the exact normalized distribution (a state with no outgoing transitions is absorbing), reporting items state=probability sorted by state, value the largest probability, key its state. Status reports the transitions or empty. Transitions carry from>to:count, prediction history carries state+steps:distribution.
 * Journaled
 * (`markov-chain-transition-added` / `markov-chain-predicted` / `markov-chain-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, transitions, predictions}`. Queryable outside
 * the run: `agentts markov-chain list <runId>
 * [--name NAME] [--json]`. Bad op/from/to/count/state/steps, duplicate transition, unknown state, predict over no transitions,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `MarkovChainRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface MarkovChainSpec {
  name?: string;
  op: "add-transition" | "predict" | "status";
  from?: string;
  to?: string;
  count?: number;
  state?: string;
  steps?: number;
}
export interface MarkovChainResult {
  name: string;
  op: "add-transition" | "predict" | "status";
  status: "transition-added" | "predicted" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  transitions: string[];
  predictions: string[];
}
export function markovChain(
  spec: MarkovChainSpec,
): MarkovChainResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `markovChain spec ${JSON.stringify(spec)} is invalid — write markovChain({ op: "add-transition", from: "sunny", to: "rainy", count: 1 })`,
    );
  }
  return trapAndRefreshBoundLocals("markovChain", withTrapSite(toJsonValue(spec, "markovChain arg"), captureTrapSite())) as MarkovChainResult;
}

// ------------------------------------------------------- gradient-descent
/**
 * GradientDescent trap (PM sequence 2026-12-23t
 * slice 6): durable named configure/minimize/status, bounded gradient descent on a convex quadratic exact deterministic so an agent tunes a parameter to its optimum instead of trial-and-error, unstable learning rate / non-convex / minimize-before-configure / reconfigure refused named,
 * host-owned and journaled. `gradientDescent({name?, op, a?, b?, c?, x0?, lr?, steps?})` with op
 * "configure" | "minimize" | "status". Configure records a convex quadratic f(x)=a*x^2+b*x+c with a>0, start x0, learning rate lr with 0<lr<1/a (unstable rates refused), and steps 1..10000; minimize iterates x := x - lr*(2a*x+b) exactly steps times and reports items x=/f=/steps= to 6 decimal places, value the final x. Status reports the config or empty. Config carries a=/b=/c=/x0=/lr=/steps= entries, run history carries x=:f=.
 * Journaled
 * (`gradient-descent-configured` / `gradient-descent-minimized` / `gradient-descent-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, runs}`. Queryable outside
 * the run: `agentts gradient-descent list <runId>
 * [--name NAME] [--json]`. Bad op/a/b/c/x0/lr/steps, unstable learning rate, non-convex quadratic, minimize before configure, reconfigure,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `GradientDescentRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface GradientDescentSpec {
  name?: string;
  op: "configure" | "minimize" | "status";
  a?: number;
  b?: number;
  c?: number;
  x0?: number;
  lr?: number;
  steps?: number;
}
export interface GradientDescentResult {
  name: string;
  op: "configure" | "minimize" | "status";
  status: "configured" | "minimized" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  runs: string[];
}
export function gradientDescent(
  spec: GradientDescentSpec,
): GradientDescentResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `gradientDescent spec ${JSON.stringify(spec)} is invalid — write gradientDescent({ op: "configure", a: 1, b: -4, c: 0, x0: 0, lr: 0.25, steps: 10 })`,
    );
  }
  return trapAndRefreshBoundLocals("gradientDescent", withTrapSite(toJsonValue(spec, "gradientDescent arg"), captureTrapSite())) as GradientDescentResult;
}

// ------------------------------------------------------- graph-coloring
/**
 * GraphColoring trap (PM sequence 2026-12-23t
 * slice 7): durable named add-edge/color/status, exact chromatic number + coloring (bounded backtracking) so an agent assigns conflict-free slots/channels with provably fewest resources, self-edge / duplicate edge / color-over-empty refused named,
 * host-owned and journaled. `graphColoring({name?, op, from?, to?})` with op
 * "add-edge" | "color" | "status". Add-edge records one undirected conflict edge (at most 12 nodes and 66 edges, self-edges and duplicate edges in either direction refused); color finds the exact chromatic number by bounded backtracking over sorted nodes (fewest colors first, lowest colors first) and reports items node=color, value the color count. Status reports the edges or empty. Edges carry from-to with sorted endpoints, coloring history carries the node=color assignment.
 * Journaled
 * (`graph-coloring-edge-added` / `graph-coloring-colored` / `graph-coloring-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, edges, colorings}`. Queryable outside
 * the run: `agentts graph-coloring list <runId>
 * [--name NAME] [--json]`. Bad op/from/to, self-edge, duplicate edge, color over no edges,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `GraphColoringRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface GraphColoringSpec {
  name?: string;
  op: "add-edge" | "color" | "status";
  from?: string;
  to?: string;
}
export interface GraphColoringResult {
  name: string;
  op: "add-edge" | "color" | "status";
  status: "edge-added" | "colored" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  edges: string[];
  colorings: string[];
}
export function graphColoring(
  spec: GraphColoringSpec,
): GraphColoringResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `graphColoring spec ${JSON.stringify(spec)} is invalid — write graphColoring({ op: "add-edge", from: "a", to: "b" })`,
    );
  }
  return trapAndRefreshBoundLocals("graphColoring", withTrapSite(toJsonValue(spec, "graphColoring arg"), captureTrapSite())) as GraphColoringResult;
}

// ------------------------------------------------------- perceptron
/**
 * Perceptron trap (PM sequence 2026-12-23u
 * slice 1): durable named add-example/train/classify/status, exact deterministic perceptron (bounded epochs, fixed order) so an agent learns a linear separator from labelled cases, inconsistent/non-separable within epoch bound / classify-before-train / duplicate id refused named,
 * host-owned and journaled. `perceptron({name?, op, id?, label?, x?, y?, epochs?})` with op
 * "add-example" | "train" | "classify" | "status". Add-example records one labelled point (label 1 or -1, at most 64 examples, duplicate ids refused); train runs the perceptron from zero weights in insertion order for at most epochs (1..1000) passes, updating on every non-positive margin, and reports w0/w1/b/epochs used once every example separates strictly — data that never separates within the bound refuses named. Classify applies the latest trained model and reports label and score. Status reports the examples or empty. Examples carry id:label:x:y, model history carries w0=,w1=,b=,epochs= and classify entries.
 * Journaled
 * (`perceptron-example-added` / `perceptron-trained` / `perceptron-classified` / `perceptron-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, examples, models}`. Queryable outside
 * the run: `agentts perceptron list <runId>
 * [--name NAME] [--json]`. Bad op/id/label/x/y/epochs, duplicate id, train over one label, non-separable data, classify before train,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `PerceptronRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface PerceptronSpec {
  name?: string;
  op: "add-example" | "train" | "classify" | "status";
  id?: string;
  label?: number;
  x?: number;
  y?: number;
  epochs?: number;
}
export interface PerceptronResult {
  name: string;
  op: "add-example" | "train" | "classify" | "status";
  status: "example-added" | "trained" | "classified" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  examples: string[];
  models: string[];
}
export function perceptron(
  spec: PerceptronSpec,
): PerceptronResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `perceptron spec ${JSON.stringify(spec)} is invalid — write perceptron({ op: "add-example", id: "p1", label: 1, x: 2, y: 1 })`,
    );
  }
  return trapAndRefreshBoundLocals("perceptron", withTrapSite(toJsonValue(spec, "perceptron arg"), captureTrapSite())) as PerceptronResult;
}

// ------------------------------------------------------- logistic-regression
/**
 * LogisticRegression trap (PM sequence 2026-12-23u
 * slice 2): durable named add-example/train/predict/status, bounded deterministic gradient descent on log-loss so an agent gets calibrated probabilities instead of hard guesses, predict-before-train / duplicate id / bad learning-rate/epochs refused named,
 * host-owned and journaled. `logisticRegression({name?, op, id?, label?, x?, y?, lr?, epochs?})` with op
 * "add-example" | "train" | "predict" | "status". Add-example records one labelled point (label 0 or 1, at most 64 examples, duplicate ids refused); train runs full-batch gradient descent on log-loss from zero weights for epochs (1..10000) passes at learning rate lr (0<lr<=10) in insertion order and reports w0/w1/b to 6 decimal places; predict applies the latest trained model through the sigmoid and reports probability and label. Status reports the examples or empty. Examples carry id:label:x:y, model history carries w0=,w1=,b=,epochs= and predict entries.
 * Journaled
 * (`logistic-regression-example-added` / `logistic-regression-trained` / `logistic-regression-predicted` / `logistic-regression-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, examples, models}`. Queryable outside
 * the run: `agentts logistic-regression list <runId>
 * [--name NAME] [--json]`. Bad op/id/label/x/y, duplicate id, train over one label, bad learning rate/epochs, predict before train,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `LogisticRegressionRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface LogisticRegressionSpec {
  name?: string;
  op: "add-example" | "train" | "predict" | "status";
  id?: string;
  label?: number;
  x?: number;
  y?: number;
  lr?: number;
  epochs?: number;
}
export interface LogisticRegressionResult {
  name: string;
  op: "add-example" | "train" | "predict" | "status";
  status: "example-added" | "trained" | "predicted" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  examples: string[];
  models: string[];
}
export function logisticRegression(
  spec: LogisticRegressionSpec,
): LogisticRegressionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `logisticRegression spec ${JSON.stringify(spec)} is invalid — write logisticRegression({ op: "add-example", id: "p1", label: 1, x: 2, y: 1 })`,
    );
  }
  return trapAndRefreshBoundLocals("logisticRegression", withTrapSite(toJsonValue(spec, "logisticRegression arg"), captureTrapSite())) as LogisticRegressionResult;
}

// ------------------------------------------------------- principal-component
/**
 * PrincipalComponent trap (PM sequence 2026-12-23u
 * slice 3): durable named add-point/compute/status, exact covariance + power-iteration first component (deterministic sign convention) so an agent reduces embedding dimensions along max variance, compute-over-<2 / duplicate point / zero-variance refused named,
 * host-owned and journaled. `principalComponent({name?, op, id?, x?, y?})` with op
 * "add-point" | "compute" | "status". Add-point records one 2-D point (at most 64 points, duplicate ids refused); compute forms the exact population covariance and runs 500 power-iteration steps seeded from the larger-norm covariance column, reporting the unit first principal component (sign fixed so its largest-magnitude entry is positive), its variance, and the explained share to 6 decimal places. Status reports the points or empty. Points carry id:x:y, component history carries pc1x=,pc1y=,variance=,explained=.
 * Journaled
 * (`principal-component-point-added` / `principal-component-computed` / `principal-component-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, points, components}`. Queryable outside
 * the run: `agentts principal-component list <runId>
 * [--name NAME] [--json]`. Bad op/id/x/y, duplicate point, compute over fewer than 2 points, zero-variance points,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `PrincipalComponentRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface PrincipalComponentSpec {
  name?: string;
  op: "add-point" | "compute" | "status";
  id?: string;
  x?: number;
  y?: number;
}
export interface PrincipalComponentResult {
  name: string;
  op: "add-point" | "compute" | "status";
  status: "point-added" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  points: string[];
  components: string[];
}
export function principalComponent(
  spec: PrincipalComponentSpec,
): PrincipalComponentResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `principalComponent spec ${JSON.stringify(spec)} is invalid — write principalComponent({ op: "add-point", id: "a", x: 2, y: 1 })`,
    );
  }
  return trapAndRefreshBoundLocals("principalComponent", withTrapSite(toJsonValue(spec, "principalComponent arg"), captureTrapSite())) as PrincipalComponentResult;
}

// ------------------------------------------------------- dynamic-time-warping
/**
 * DynamicTimeWarping trap (PM sequence 2026-12-23u
 * slice 4): durable named configure/distance/status, exact DTW distance + alignment cost so an agent compares time series with phase shifts instead of naive point-wise distance, reconfigure / distance-before-configure / empty series refused named,
 * host-owned and journaled. `dynamicTimeWarping({name?, op, a?, b?})` with op
 * "configure" | "distance" | "status". Configure records two series a and b (1..64 finite values each, empty series refused); distance runs the exact dynamic-time-warping DP with absolute-difference local cost and reports the total distance plus the optimal alignment path length (backtrack prefers diagonal, then up, then left). Status reports the config or empty. Config carries a=/b= series entries, distance history carries distance=,path=.
 * Journaled
 * (`dynamic-time-warping-configured` / `dynamic-time-warping-computed` / `dynamic-time-warping-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, distances}`. Queryable outside
 * the run: `agentts dynamic-time-warping list <runId>
 * [--name NAME] [--json]`. Bad op/a/b, empty series, reconfigure, distance before configure,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `DynamicTimeWarpingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface DynamicTimeWarpingSpec {
  name?: string;
  op: "configure" | "distance" | "status";
  a?: number[];
  b?: number[];
}
export interface DynamicTimeWarpingResult {
  name: string;
  op: "configure" | "distance" | "status";
  status: "configured" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  distances: string[];
}
export function dynamicTimeWarping(
  spec: DynamicTimeWarpingSpec,
): DynamicTimeWarpingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `dynamicTimeWarping spec ${JSON.stringify(spec)} is invalid — write dynamicTimeWarping({ op: "configure", a: [0, 1, 2], b: [0, 2, 2] })`,
    );
  }
  return trapAndRefreshBoundLocals("dynamicTimeWarping", withTrapSite(toJsonValue(spec, "dynamicTimeWarping arg"), captureTrapSite())) as DynamicTimeWarpingResult;
}

// ------------------------------------------------------- monte-carlo
/**
 * MonteCarlo trap (PM sequence 2026-12-23u
 * slice 5): durable named configure/estimate/status, seeded deterministic Monte Carlo estimate with exact reproducible value so an agent estimates intractable quantities reproducibly, reconfigure / estimate-before-configure / bad sample count refused named,
 * host-owned and journaled. `monteCarlo({name?, op, seed?, samples?})` with op
 * "configure" | "estimate" | "status". Configure records a seed (0..2147483647) and sample count (1..1000000); estimate draws that many uniform points in the unit square from a seeded 32-bit LCG (Math.imul arithmetic, identical on every replay) and reports the pi estimate 4*inside/samples plus the inside count, exact to 6 decimal places. Status reports the config or empty. Config carries seed=/samples= entries, estimate history carries pi=,inside=,samples=.
 * Journaled
 * (`monte-carlo-configured` / `monte-carlo-estimated` / `monte-carlo-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, estimates}`. Queryable outside
 * the run: `agentts monte-carlo list <runId>
 * [--name NAME] [--json]`. Bad op/seed, bad sample count, reconfigure, estimate before configure,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `MonteCarloRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface MonteCarloSpec {
  name?: string;
  op: "configure" | "estimate" | "status";
  seed?: number;
  samples?: number;
}
export interface MonteCarloResult {
  name: string;
  op: "configure" | "estimate" | "status";
  status: "configured" | "estimated" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  estimates: string[];
}
export function monteCarlo(
  spec: MonteCarloSpec,
): MonteCarloResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `monteCarlo spec ${JSON.stringify(spec)} is invalid — write monteCarlo({ op: "configure", seed: 42, samples: 1000 })`,
    );
  }
  return trapAndRefreshBoundLocals("monteCarlo", withTrapSite(toJsonValue(spec, "monteCarlo arg"), captureTrapSite())) as MonteCarloResult;
}

// ------------------------------------------------------- simulated-annealing
/**
 * SimulatedAnnealing trap (PM sequence 2026-12-23u
 * slice 6): durable named configure/optimize/status, seeded deterministic annealing on a bounded discrete objective so an agent escapes local optima reproducibly, reconfigure / optimize-before-configure / bad temperature schedule refused named,
 * host-owned and journaled. `simulatedAnnealing({name?, op, seed?, start?, t0?, t1?, steps?})` with op
 * "configure" | "optimize" | "status". Configure records a seed, integer start in -30..30, temperatures t0>t1>0, and steps 1..100000; optimize anneals the two-well objective f(x)=min((x+6)^2+2,(x-8)^2) over integers -30..30 with a seeded 32-bit LCG, geometric cooling t0 to t1, proposals within +/-10, and reports the best x, its f, and the final x — identical on every replay. Status reports the config or empty. Config carries seed=/start=/t0=/t1=/steps= entries, run history carries best=,f=,final=.
 * Journaled
 * (`simulated-annealing-configured` / `simulated-annealing-optimized` / `simulated-annealing-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, runs}`. Queryable outside
 * the run: `agentts simulated-annealing list <runId>
 * [--name NAME] [--json]`. Bad op/seed/start/steps, bad temperature schedule, reconfigure, optimize before configure,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `SimulatedAnnealingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SimulatedAnnealingSpec {
  name?: string;
  op: "configure" | "optimize" | "status";
  seed?: number;
  start?: number;
  t0?: number;
  t1?: number;
  steps?: number;
}
export interface SimulatedAnnealingResult {
  name: string;
  op: "configure" | "optimize" | "status";
  status: "configured" | "optimized" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  runs: string[];
}
export function simulatedAnnealing(
  spec: SimulatedAnnealingSpec,
): SimulatedAnnealingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `simulatedAnnealing spec ${JSON.stringify(spec)} is invalid — write simulatedAnnealing({ op: "configure", seed: 7, start: -6, t0: 20, t1: 0.01, steps: 2000 })`,
    );
  }
  return trapAndRefreshBoundLocals("simulatedAnnealing", withTrapSite(toJsonValue(spec, "simulatedAnnealing arg"), captureTrapSite())) as SimulatedAnnealingResult;
}

// ------------------------------------------------------- prim-mst
/**
 * PrimMst trap (PM sequence 2026-12-23u
 * slice 7): durable named add-edge/tree/status, exact minimum spanning tree (Prim, deterministic tie-break) so an agent connects all nodes at least total cost, self-edge / duplicate edge / disconnected graph refused named,
 * host-owned and journaled. `primMst({name?, op, from?, to?, weight?})` with op
 * "add-edge" | "tree" | "status". Add-edge records one undirected weighted edge (weight positive, at most 12 nodes and 66 edges, self-edges and duplicate edges in either direction refused); tree runs Prim from the smallest node, always taking the cheapest crossing edge with ties broken by the sorted edge string, and reports the chosen edges in Prim order plus the total cost — a disconnected graph refuses named. Status reports the edges or empty. Edges carry from~to:weight with sorted endpoints, tree history carries the chosen edges joined by +.
 * Journaled
 * (`prim-mst-edge-added` / `prim-mst-spanned` / `prim-mst-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, edges, trees}`. Queryable outside
 * the run: `agentts prim-mst list <runId>
 * [--name NAME] [--json]`. Bad op/from/to/weight, self-edge, duplicate edge, tree over no edges, disconnected graph,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `PrimMstRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface PrimMstSpec {
  name?: string;
  op: "add-edge" | "tree" | "status";
  from?: string;
  to?: string;
  weight?: number;
}
export interface PrimMstResult {
  name: string;
  op: "add-edge" | "tree" | "status";
  status: "edge-added" | "spanned" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  edges: string[];
  trees: string[];
}
export function primMst(
  spec: PrimMstSpec,
): PrimMstResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `primMst spec ${JSON.stringify(spec)} is invalid — write primMst({ op: "add-edge", from: "a", to: "b", weight: 1 })`,
    );
  }
  return trapAndRefreshBoundLocals("primMst", withTrapSite(toJsonValue(spec, "primMst arg"), captureTrapSite())) as PrimMstResult;
}

// ------------------------------------------------------- random-forest
/**
 * RandomForest trap (PM sequence 2026-12-23v
 * slice 1): durable named add-example/train/classify/status, seeded deterministic bootstrap ensemble of bounded decision stumps so an agent gets robust classification with vote share, classify-before-train / duplicate id / bad tree count refused named,
 * host-owned and journaled. `randomForest({name?, op, id?, label?, x?, y?, seed?, trees?})` with op
 * "add-example" | "train" | "classify" | "status". Add-example records one labelled point (label 1 or -1, at most 64 examples, duplicate ids refused); train takes a seed (0..2147483647) and an odd tree count (1..51), and for each tree draws a bootstrap resample of the examples from a seeded 32-bit LCG (Math.imul arithmetic, identical on every replay), picks the x or y feature from the next draw, and fits the decision stump (threshold at a bootstrap feature value, majority label each side, ties to the smallest threshold) with fewest bootstrap errors; classify reports the majority label, the winning votes, and the vote share. Status reports the examples or empty. Examples carry id:label:x:y, model history carries seed=/trees=/stumps= (stump feature<=threshold:left/right) and label=/votes=/share= entries.
 * Journaled
 * (`random-forest-example-added` / `random-forest-trained` / `random-forest-classified` / `random-forest-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, examples, models}`. Queryable outside
 * the run: `agentts random-forest list <runId>
 * [--name NAME] [--json]`. Bad op/id/label/x/y, duplicate id, bad seed, bad tree count, train over one label, classify before train,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `RandomForestRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface RandomForestSpec {
  name?: string;
  op: "add-example" | "train" | "classify" | "status";
  id?: string;
  label?: number;
  x?: number;
  y?: number;
  seed?: number;
  trees?: number;
}
export interface RandomForestResult {
  name: string;
  op: "add-example" | "train" | "classify" | "status";
  status: "example-added" | "trained" | "classified" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  examples: string[];
  models: string[];
}
export function randomForest(
  spec: RandomForestSpec,
): RandomForestResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `randomForest spec ${JSON.stringify(spec)} is invalid — write randomForest({ op: "add-example", id: "a", label: 1, x: 2, y: 0 })`,
    );
  }
  return trapAndRefreshBoundLocals("randomForest", withTrapSite(toJsonValue(spec, "randomForest arg"), captureTrapSite())) as RandomForestResult;
}

// ------------------------------------------------------- support-vector
/**
 * SupportVector trap (PM sequence 2026-12-23v
 * slice 2): durable named add-example/train/classify/status, bounded deterministic margin classifier (fixed-order subgradient, exact scaled weights) so an agent separates cases with maximum-margin robustness, classify-before-train / duplicate id / non-separable refused named,
 * host-owned and journaled. `supportVector({name?, op, id?, label?, x?, y?, epochs?})` with op
 * "add-example" | "train" | "classify" | "status". Add-example records one labelled point (label 1 or -1, at most 64 examples, duplicate ids refused); train takes epochs (1..1000) and runs fixed-order Pegasos subgradient descent on the hinge loss with lambda=1 (step t counts every example visit, eta=1/t, weights shrink by 1-eta each visit and move by eta*label*x on a margin below 1, bias unregularized), refusing named when the result does not separate the examples; the stored weights are exact to 6 decimal places and classify scores with those stored weights, reporting label and score. Train also reports the geometric margin (smallest label*score over the weight norm). Status reports the examples or empty. Examples carry id:label:x:y, model history carries w0=/w1=/b=/margin=/epochs= and label=/score= entries.
 * Journaled
 * (`support-vector-example-added` / `support-vector-trained` / `support-vector-classified` / `support-vector-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, examples, models}`. Queryable outside
 * the run: `agentts support-vector list <runId>
 * [--name NAME] [--json]`. Bad op/id/label/x/y, duplicate id, bad epochs, train over one label, non-separable examples, classify before train,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `SupportVectorRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SupportVectorSpec {
  name?: string;
  op: "add-example" | "train" | "classify" | "status";
  id?: string;
  label?: number;
  x?: number;
  y?: number;
  epochs?: number;
}
export interface SupportVectorResult {
  name: string;
  op: "add-example" | "train" | "classify" | "status";
  status: "example-added" | "trained" | "classified" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  examples: string[];
  models: string[];
}
export function supportVector(
  spec: SupportVectorSpec,
): SupportVectorResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `supportVector spec ${JSON.stringify(spec)} is invalid — write supportVector({ op: "add-example", id: "a", label: 1, x: 2, y: 0 })`,
    );
  }
  return trapAndRefreshBoundLocals("supportVector", withTrapSite(toJsonValue(spec, "supportVector arg"), captureTrapSite())) as SupportVectorResult;
}

// ------------------------------------------------------- adaboost
/**
 * Adaboost trap (PM sequence 2026-12-23v
 * slice 3): durable named add-example/train/classify/status, deterministic weighted-stump boosting with exact alphas/weights so an agent turns weak heuristics into a strong classifier, classify-before-train / duplicate id / perfect-or-random stump refused named,
 * host-owned and journaled. `adaboost({name?, op, id?, label?, x?, y?, rounds?})` with op
 * "add-example" | "train" | "classify" | "status". Add-example records one labelled point (label 1 or -1, at most 64 examples, duplicate ids refused); train takes rounds (1..50) and each round picks the decision stump (x or y feature, threshold at a midpoint of sorted example values, either label on the left; ties to x before y, then smallest threshold, then left label 1) with smallest weighted error under the current example weights, refusing named when that error is 0 (perfect stump, alpha would be infinite) or at least 1/2 (random stump, alpha would not be positive); alpha is 0.5*ln((1-err)/err) exact to 6 decimal places, example weights multiply by exp(-alpha*label*prediction) and renormalize. Classify reports the label and the alpha-weighted score sum. Status reports the examples or empty. Examples carry id:label:x:y, model history carries rounds=/stumps= (stump feature<=threshold:left/right@alpha) and label=/score= entries.
 * Journaled
 * (`adaboost-example-added` / `adaboost-trained` / `adaboost-classified` / `adaboost-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, examples, models}`. Queryable outside
 * the run: `agentts adaboost list <runId>
 * [--name NAME] [--json]`. Bad op/id/label/x/y, duplicate id, bad rounds, train over one label, perfect stump, random stump, classify before train,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `AdaboostRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface AdaboostSpec {
  name?: string;
  op: "add-example" | "train" | "classify" | "status";
  id?: string;
  label?: number;
  x?: number;
  y?: number;
  rounds?: number;
}
export interface AdaboostResult {
  name: string;
  op: "add-example" | "train" | "classify" | "status";
  status: "example-added" | "trained" | "classified" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  examples: string[];
  models: string[];
}
export function adaboost(
  spec: AdaboostSpec,
): AdaboostResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `adaboost spec ${JSON.stringify(spec)} is invalid — write adaboost({ op: "add-example", id: "a", label: 1, x: 0, y: 0 })`,
    );
  }
  return trapAndRefreshBoundLocals("adaboost", withTrapSite(toJsonValue(spec, "adaboost arg"), captureTrapSite())) as AdaboostResult;
}

// ------------------------------------------------------- hidden-markov
/**
 * HiddenMarkov trap (PM sequence 2026-12-23v
 * slice 4): durable named configure/decode/status, exact Viterbi decode over bounded states/observations so an agent infers the likeliest hidden regime sequence from noisy signals, reconfigure / decode-before-configure / unknown observation refused named,
 * host-owned and journaled. `hiddenMarkov({name?, op, states?, symbols?, start?, trans?, emit?, sequence?})` with op
 * "configure" | "decode" | "status". Configure records 2..4 hidden states, 1..8 observation symbols, a start distribution, a row-major transition matrix, and a row-major emission matrix (every entry in 0..1, every row summing to 1 within 1e-6; reconfiguring refused); decode takes a sequence of 1..32 symbols and runs exact Viterbi in log space (zero probabilities are -infinity, ties to the smallest state index), reporting the likeliest state path and its log score exact to 6 decimal places, refusing named on an unknown observation or a sequence no path can produce. Status reports the config or empty. Config carries states=/symbols=/start=/trans=/emit= entries with |-joined values, decode history carries path=/score= entries.
 * Journaled
 * (`hidden-markov-configured` / `hidden-markov-decoded` / `hidden-markov-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, decodes}`. Queryable outside
 * the run: `agentts hidden-markov list <runId>
 * [--name NAME] [--json]`. Bad op/states/symbols/start/trans/emit/sequence, reconfigure, decode before configure, unknown observation, impossible sequence,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `HiddenMarkovRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface HiddenMarkovSpec {
  name?: string;
  op: "configure" | "decode" | "status";
  states?: string[];
  symbols?: string[];
  start?: number[];
  trans?: number[];
  emit?: number[];
  sequence?: string[];
}
export interface HiddenMarkovResult {
  name: string;
  op: "configure" | "decode" | "status";
  status: "configured" | "decoded" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  decodes: string[];
}
export function hiddenMarkov(
  spec: HiddenMarkovSpec,
): HiddenMarkovResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `hiddenMarkov spec ${JSON.stringify(spec)} is invalid — write hiddenMarkov({ op: "configure", states: ["sunny", "rainy"], symbols: ["walk", "shop"], start: [0.6, 0.4], trans: [0.7, 0.3, 0.4, 0.6], emit: [0.6, 0.4, 0.1, 0.9] })`,
    );
  }
  return trapAndRefreshBoundLocals("hiddenMarkov", withTrapSite(toJsonValue(spec, "hiddenMarkov arg"), captureTrapSite())) as HiddenMarkovResult;
}

// ------------------------------------------------------- q-learning
/**
 * QLearning trap (PM sequence 2026-12-23v
 * slice 5): durable named configure/update/policy/status, bounded deterministic tabular Q-learning with exact scaled Q values so an agent learns which action pays in each state, update-before-configure / unknown state-action / bad alpha-gamma refused named,
 * host-owned and journaled. `qLearning({name?, op, states?, actions?, alpha?, gamma?, state?, action?, reward?, nextState?})` with op
 * "configure" | "update" | "policy" | "status". Configure records 1..16 states, 1..8 actions, a learning rate alpha in (0,1], and a discount gamma in [0,1) (reconfiguring refused); update takes state/action/reward/nextState and applies the tabular Q update Q += alpha*(reward + gamma*max Q(nextState,.) - Q) with Q starting at 0 and stored exact to 6 decimal places, refusing named on an unknown state, action, or next state; policy reports, per state in configured order, the best action (ties to the earliest configured action) with its Q value. Status reports the config or empty. Config carries states=/actions=/alpha=/gamma= entries, update history carries q=state|action=value entries (the table is the latest value per pair) and policy= entries.
 * Journaled
 * (`q-learning-configured` / `q-learning-updated` / `q-learning-policy` / `q-learning-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, updates}`. Queryable outside
 * the run: `agentts q-learning list <runId>
 * [--name NAME] [--json]`. Bad op/states/actions/alpha/gamma/state/action/reward/nextState, reconfigure, update before configure, unknown state, unknown action,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `QLearningRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface QLearningSpec {
  name?: string;
  op: "configure" | "update" | "policy" | "status";
  states?: string[];
  actions?: string[];
  alpha?: number;
  gamma?: number;
  state?: string;
  action?: string;
  reward?: number;
  nextState?: string;
}
export interface QLearningResult {
  name: string;
  op: "configure" | "update" | "policy" | "status";
  status: "configured" | "updated" | "policy" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  updates: string[];
}
export function qLearning(
  spec: QLearningSpec,
): QLearningResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `qLearning spec ${JSON.stringify(spec)} is invalid — write qLearning({ op: "configure", states: ["s0", "s1"], actions: ["left", "right"], alpha: 0.5, gamma: 0.9 })`,
    );
  }
  return trapAndRefreshBoundLocals("qLearning", withTrapSite(toJsonValue(spec, "qLearning arg"), captureTrapSite())) as QLearningResult;
}

// ------------------------------------------------------- thompson-sampling
/**
 * ThompsonSampling trap (PM sequence 2026-12-23v
 * slice 6): durable named add-arm/record/sample/status, seeded deterministic Beta-posterior sampling so an agent balances explore/exploit with reproducible choices, sample-before-arms / duplicate arm / unknown arm refused named,
 * host-owned and journaled. `thompsonSampling({name?, op, arm?, outcome?, seed?})` with op
 * "add-arm" | "record" | "sample" | "status". Add-arm registers one arm (at most 16, duplicate arms refused); record takes an arm and an outcome (1 success, 0 failure; unknown arms refused) and updates its Beta posterior from a uniform prior, so alpha=1+successes and beta=1+failures; sample takes a seed (0..2147483647) and draws one exact Beta(alpha,beta) sample per arm in registration order from a seeded 32-bit LCG, using the order-statistic identity for integer parameters (the alpha-th smallest of alpha+beta-1 uniforms), then chooses the arm with the largest sample (ties to the earliest registered) and reports every sample exact to 6 decimal places. Status reports the arms or empty. Arms carry arm:successes:failures, sample history carries chosen=/samples= entries.
 * Journaled
 * (`thompson-sampling-arm-added` / `thompson-sampling-recorded` / `thompson-sampling-sampled` / `thompson-sampling-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, arms, samples}`. Queryable outside
 * the run: `agentts thompson-sampling list <runId>
 * [--name NAME] [--json]`. Bad op/arm/outcome/seed, duplicate arm, unknown arm, sample before arms,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `ThompsonSamplingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ThompsonSamplingSpec {
  name?: string;
  op: "add-arm" | "record" | "sample" | "status";
  arm?: string;
  outcome?: number;
  seed?: number;
}
export interface ThompsonSamplingResult {
  name: string;
  op: "add-arm" | "record" | "sample" | "status";
  status: "arm-added" | "recorded" | "sampled" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  arms: string[];
  samples: string[];
}
export function thompsonSampling(
  spec: ThompsonSamplingSpec,
): ThompsonSamplingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `thompsonSampling spec ${JSON.stringify(spec)} is invalid — write thompsonSampling({ op: "add-arm", arm: "a" })`,
    );
  }
  return trapAndRefreshBoundLocals("thompsonSampling", withTrapSite(toJsonValue(spec, "thompsonSampling arg"), captureTrapSite())) as ThompsonSamplingResult;
}

// ------------------------------------------------------- fourier-transform
/**
 * FourierTransform trap (PM sequence 2026-12-23v
 * slice 7): durable named configure/transform/status, exact bounded DFT magnitude/phase (scaled integers) so an agent finds dominant periodicities in a metric series, reconfigure / transform-before-configure / empty series refused named,
 * host-owned and journaled. `fourierTransform({name?, op, series?})` with op
 * "configure" | "transform" | "status". Configure records a series of 1..64 finite numbers (empty series and reconfiguring refused); transform computes the exact discrete Fourier transform X_k = sum_n x_n * exp(-2*pi*i*k*n/N) for every bin k and reports magnitude and phase as scaled integers (magnitudeMilli = round(1000*|X_k|), phaseMilliRad = round(1000*atan2(Im,Re)), phase 0 when the magnitude rounds to 0), plus the dominant bin — the largest magnitude excluding the DC bin 0 when N>1, ties to the smallest k. Status reports the config or empty. Config carries a series= entry with |-joined values, transform history carries dominant=/bins= entries (bin bin:magnitudeMilli:phaseMilliRad).
 * Journaled
 * (`fourier-transform-configured` / `fourier-transform-transformed` / `fourier-transform-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, transforms}`. Queryable outside
 * the run: `agentts fourier-transform list <runId>
 * [--name NAME] [--json]`. Bad op/series, empty series, reconfigure, transform before configure,
 * fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse
 * named `FourierTransformRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface FourierTransformSpec {
  name?: string;
  op: "configure" | "transform" | "status";
  series?: number[];
}
export interface FourierTransformResult {
  name: string;
  op: "configure" | "transform" | "status";
  status: "configured" | "transformed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  transforms: string[];
}
export function fourierTransform(
  spec: FourierTransformSpec,
): FourierTransformResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `fourierTransform spec ${JSON.stringify(spec)} is invalid — write fourierTransform({ op: "configure", series: [1, 1, 0, 0] })`,
    );
  }
  return trapAndRefreshBoundLocals("fourierTransform", withTrapSite(toJsonValue(spec, "fourierTransform arg"), captureTrapSite())) as FourierTransformResult;
}

// ------------------------------------------------------- genetic-algorithm
/**
 * GeneticAlgorithm trap (PM sequence 2026-12-23w
 * slice 1): durable named configure/evolve/status, seeded deterministic evolution (elite + top-half crossover/mutation, exact fitness) over a bounded weighted-bit objective so an agent searches a combinatorial config space reproducibly instead of random trial, reconfigure / evolve-before-configure / bad population-generations-weights refused named,
 * host-owned and journaled. `geneticAlgorithm({name?, op, seed?, population?, generations?, weights?})` with op
 * "configure" | "evolve" | "status". Configure records seed (0..2147483647), population (2..32), generations (1..50) and 1..16 integer weights (-100..100; empty weights and reconfiguring refused); evolve runs a seeded LCG (state=(1664525*state+1013904223) mod 2^32) genetic algorithm: random bit genomes, fitness=sum(weights[i]*bit[i]), each generation sorts by fitness desc (genome lex tie-break), keeps the elite, and fills the rest by single-point crossover of two parents drawn from the top half plus per-bit mutation at rate 0.1 — seed 42, population 8, generations 10, weights [3,-2,5,1] gives best genome 1011, fitness 9. Status reports the config or empty. Config carries a seed=/population=/generations=/weights= entry, evolution history carries best=/fitness= entries.
 * Journaled
 * (`genetic-algorithm-configured` / `genetic-algorithm-evolved` / `genetic-algorithm-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, evolutions}`. Queryable outside
 * the run: `agentts genetic-algorithm list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `GeneticAlgorithmRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface GeneticAlgorithmSpec {
  name?: string;
  op: "configure" | "evolve" | "status";
  seed?: number;
  population?: number;
  generations?: number;
  weights?: number[];
}
export interface GeneticAlgorithmResult {
  name: string;
  op: "configure" | "evolve" | "status";
  status: "configured" | "evolved" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  evolutions: string[];
}
export function geneticAlgorithm(
  spec: GeneticAlgorithmSpec,
): GeneticAlgorithmResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `geneticAlgorithm spec ${JSON.stringify(spec)} is invalid — write geneticAlgorithm({ op: "configure", seed: 42, population: 8, generations: 10, weights: [3, -2, 5, 1] })`,
    );
  }
  return trapAndRefreshBoundLocals("geneticAlgorithm", withTrapSite(toJsonValue(spec, "geneticAlgorithm arg"), captureTrapSite())) as GeneticAlgorithmResult;
}

// ------------------------------------------------------- alpha-beta-search
/**
 * AlphaBetaSearch trap (PM sequence 2026-12-23w
 * slice 2): durable named configure/search/status, exact minimax with alpha-beta pruning over a bounded binary game tree (value, best first move, leaves visited) so an agent plans against an adversary without expanding pruned branches, reconfigure / search-before-configure / leaves-not-2^depth refused named,
 * host-owned and journaled. `alphaBetaSearch({name?, op, depth?, values?})` with op
 * "configure" | "search" | "status". Configure records depth (1..6) and exactly 2^depth integer leaf values (empty values and reconfiguring refused); search runs minimax (max at the root, alternating) with alpha-beta pruning left-to-right and reports the root value, the best first move (0=left, 1=right, ties to 0) and leaves actually visited — depth 3, values [3,5,6,9,1,2,0,-1] gives value 5, move 0, visited 5 of 8. Status reports the config or empty. Config carries a depth=/values= entry, search history carries move=/value=/visited= entries.
 * Journaled
 * (`alpha-beta-search-configured` / `alpha-beta-search-searched` / `alpha-beta-search-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, searches}`. Queryable outside
 * the run: `agentts alpha-beta-search list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `AlphaBetaSearchRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface AlphaBetaSearchSpec {
  name?: string;
  op: "configure" | "search" | "status";
  depth?: number;
  values?: number[];
}
export interface AlphaBetaSearchResult {
  name: string;
  op: "configure" | "search" | "status";
  status: "configured" | "searched" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  searches: string[];
}
export function alphaBetaSearch(
  spec: AlphaBetaSearchSpec,
): AlphaBetaSearchResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `alphaBetaSearch spec ${JSON.stringify(spec)} is invalid — write alphaBetaSearch({ op: "configure", depth: 3, values: [3, 5, 6, 9, 1, 2, 0, -1] })`,
    );
  }
  return trapAndRefreshBoundLocals("alphaBetaSearch", withTrapSite(toJsonValue(spec, "alphaBetaSearch arg"), captureTrapSite())) as AlphaBetaSearchResult;
}

// ------------------------------------------------------- autocorrelation
/**
 * Autocorrelation trap (PM sequence 2026-12-23w
 * slice 3): durable named configure/compute/status, exact normalized autocorrelation per lag (scaled integers) + dominant lag so an agent finds the true repeat period of a metric series, reconfigure / compute-before-configure / constant-series / bad max-lag refused named,
 * host-owned and journaled. `autocorrelation({name?, op, series?, maxLag?})` with op
 * "configure" | "compute" | "status". Configure records a series of 2..64 finite numbers and maxLag (1..series length-1; empty series, constant series and reconfiguring refused); compute reports normalized autocorrelation r_k = sum((x_t-mean)(x_{t+k}-mean)) / sum((x-mean)^2) per lag 1..maxLag as scaled integers round(1000*r_k), plus the dominant lag (largest r_k, ties smallest) — series [1,0,1,0,1,0], maxLag 3 gives lags 1:-833, 2:667, 3:-500, dominant 2. Status reports the config or empty. Config carries a maxLag=/series= entry, computation history carries dominant=/lags= entries.
 * Journaled
 * (`autocorrelation-configured` / `autocorrelation-computed` / `autocorrelation-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts autocorrelation list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `AutocorrelationRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface AutocorrelationSpec {
  name?: string;
  op: "configure" | "compute" | "status";
  series?: number[];
  maxLag?: number;
}
export interface AutocorrelationResult {
  name: string;
  op: "configure" | "compute" | "status";
  status: "configured" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function autocorrelation(
  spec: AutocorrelationSpec,
): AutocorrelationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `autocorrelation spec ${JSON.stringify(spec)} is invalid — write autocorrelation({ op: "configure", series: [1, 0, 1, 0, 1, 0], maxLag: 3 })`,
    );
  }
  return trapAndRefreshBoundLocals("autocorrelation", withTrapSite(toJsonValue(spec, "autocorrelation arg"), captureTrapSite())) as AutocorrelationResult;
}

// ------------------------------------------------------- ridge-regression
/**
 * RidgeRegression trap (PM sequence 2026-12-23w
 * slice 4): durable named add-example/train/predict/status, closed-form L2-regularized linear fit (exact scaled slope/intercept) so an agent gets a stable predictor from few noisy points instead of an overfit line, predict-before-train / duplicate id / singular-or-bad-lambda refused named,
 * host-owned and journaled. `ridgeRegression({name?, op, id?, x?, y?, lambda?})` with op
 * "add-example" | "train" | "predict" | "status". Add-example records id/x/y points (duplicate id and add-after-train refused); train solves the ridge normal equations [n,Sx;Sx,Sxx+lambda][intercept;slope]=[Sy;Sxy] in closed form (lambda 0..1000000, at least two examples, singular refused, retrain refused) reporting slope/intercept as scaled integers — points (0,1),(1,3),(2,5), lambda 1 gives slopeMilli 1333, interceptMilli 1667; predict reports round(1000*(intercept+slope*x)) (x=3 gives 5667; predict before train refused). Status reports the examples or empty. Examples carry id:x:y entries, model history carries lambda=/slope=/intercept= and x=/predictionMilli= entries.
 * Journaled
 * (`ridge-regression-example-added` / `ridge-regression-trained` / `ridge-regression-predicted` / `ridge-regression-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, examples, models}`. Queryable outside
 * the run: `agentts ridge-regression list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `RidgeRegressionRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface RidgeRegressionSpec {
  name?: string;
  op: "add-example" | "train" | "predict" | "status";
  id?: string;
  x?: number;
  y?: number;
  lambda?: number;
}
export interface RidgeRegressionResult {
  name: string;
  op: "add-example" | "train" | "predict" | "status";
  status: "example-added" | "trained" | "predicted" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  examples: string[];
  models: string[];
}
export function ridgeRegression(
  spec: RidgeRegressionSpec,
): RidgeRegressionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `ridgeRegression spec ${JSON.stringify(spec)} is invalid — write ridgeRegression({ op: "add-example", id: "e1", x: 0, y: 1 })`,
    );
  }
  return trapAndRefreshBoundLocals("ridgeRegression", withTrapSite(toJsonValue(spec, "ridgeRegression arg"), captureTrapSite())) as RidgeRegressionResult;
}

// ------------------------------------------------------- set-cover
/**
 * SetCover trap (PM sequence 2026-12-23w
 * slice 5): durable named add-set/cover/status, exact minimum set cover (bounded subsets, lex tie-break) so an agent picks the fewest tools/capabilities covering a requirement set, cover-over-empty / duplicate set / uncoverable refused named,
 * host-owned and journaled. `setCover({name?, op, id?, elements?, universe?})` with op
 * "add-set" | "cover" | "status". Add-set records a named set of 1..16 elements (duplicate id refused, at most 16 sets); cover takes a universe of 1..16 elements and finds the exact minimum number of sets covering it by enumerating subsets in increasing size (lexicographic id tie-break; cover over empty, unknown element and uncoverable refused) — sets s1={a,b}, s2={b,c}, s3={c,d}, s4={a,d} over universe {a,b,c,d} gives cover s1,s3, size 2. Status reports the sets or empty. Sets carry id:elements entries, cover history carries universe=/cover= entries.
 * Journaled
 * (`set-cover-set-added` / `set-cover-covered` / `set-cover-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, sets, covers}`. Queryable outside
 * the run: `agentts set-cover list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `SetCoverRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SetCoverSpec {
  name?: string;
  op: "add-set" | "cover" | "status";
  id?: string;
  elements?: string[];
  universe?: string[];
}
export interface SetCoverResult {
  name: string;
  op: "add-set" | "cover" | "status";
  status: "set-added" | "covered" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  sets: string[];
  covers: string[];
}
export function setCover(
  spec: SetCoverSpec,
): SetCoverResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `setCover spec ${JSON.stringify(spec)} is invalid — write setCover({ op: "add-set", id: "s1", elements: ["a", "b"] })`,
    );
  }
  return trapAndRefreshBoundLocals("setCover", withTrapSite(toJsonValue(spec, "setCover arg"), captureTrapSite())) as SetCoverResult;
}

// ------------------------------------------------------- articulation-points
/**
 * ArticulationPoints trap (PM sequence 2026-12-23w
 * slice 6): durable named add-edge/compute/status, exact DFS lowlink articulation points so an agent finds single points of failure in a dependency graph before relying on it, self-edge / duplicate edge / compute-over-empty refused named,
 * host-owned and journaled. `articulationPoints({name?, op, from?, to?})` with op
 * "add-edge" | "compute" | "status". Add-edge records an undirected edge between named nodes (self-edge and duplicate edge in either direction refused); compute runs DFS discovery/lowlink over every component and reports the articulation points — nodes whose removal disconnects the graph — sorted, plus the component count: edges a-b, b-c, c-d, c-e give points b,c, components 1 (compute over empty refused). Status reports the edges or empty. Edges carry from|to entries, computation history carries points=/components= entries.
 * Journaled
 * (`articulation-points-edge-added` / `articulation-points-computed` / `articulation-points-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, edges, computations}`. Queryable outside
 * the run: `agentts articulation-points list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ArticulationPointsRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ArticulationPointsSpec {
  name?: string;
  op: "add-edge" | "compute" | "status";
  from?: string;
  to?: string;
}
export interface ArticulationPointsResult {
  name: string;
  op: "add-edge" | "compute" | "status";
  status: "edge-added" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  edges: string[];
  computations: string[];
}
export function articulationPoints(
  spec: ArticulationPointsSpec,
): ArticulationPointsResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `articulationPoints spec ${JSON.stringify(spec)} is invalid — write articulationPoints({ op: "add-edge", from: "a", to: "b" })`,
    );
  }
  return trapAndRefreshBoundLocals("articulationPoints", withTrapSite(toJsonValue(spec, "articulationPoints arg"), captureTrapSite())) as ArticulationPointsResult;
}

// ------------------------------------------------------- roc-auc
/**
 * RocAuc trap (PM sequence 2026-12-23w
 * slice 7): durable named add-example/compute/status, exact Mann-Whitney ROC AUC (ties half, scaled integer) so an agent judges classifier ranking quality instead of raw accuracy, compute-over-empty / single-class / duplicate id / bad label-score refused named,
 * host-owned and journaled. `rocAuc({name?, op, id?, label?, score?})` with op
 * "add-example" | "compute" | "status". Add-example records id, binary label (0/1) and score (0..1; duplicate id refused); compute reports the exact Mann-Whitney ROC AUC — P(positive score > negative score) + 0.5*P(tie) — as a scaled integer round(1000*AUC) with positive/negative counts: positives scored 0.9, 0.7 and negatives 0.6, 0.8 give aucMilli 750 (compute over empty and single-class refused). Status reports the examples or empty. Examples carry id:label:score entries, computation history carries aucMilli=/positives=/negatives= entries.
 * Journaled
 * (`roc-auc-example-added` / `roc-auc-computed` / `roc-auc-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, examples, computations}`. Queryable outside
 * the run: `agentts roc-auc list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `RocAucRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface RocAucSpec {
  name?: string;
  op: "add-example" | "compute" | "status";
  id?: string;
  label?: number;
  score?: number;
}
export interface RocAucResult {
  name: string;
  op: "add-example" | "compute" | "status";
  status: "example-added" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  examples: string[];
  computations: string[];
}
export function rocAuc(
  spec: RocAucSpec,
): RocAucResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `rocAuc spec ${JSON.stringify(spec)} is invalid — write rocAuc({ op: "add-example", id: "p1", label: 1, score: 0.9 })`,
    );
  }
  return trapAndRefreshBoundLocals("rocAuc", withTrapSite(toJsonValue(spec, "rocAuc arg"), captureTrapSite())) as RocAucResult;
}


// ------------------------------------------------------- cross-validation
/**
 * CrossValidation trap (PM sequence 2026-12-23x
 * slice 1): durable named add-example/evaluate/status, exact deterministic k-fold mean squared error (scaled integer, fold = index mod k, train-mean predictor) so an agent estimates generalization honestly instead of trusting training fit, evaluate-over-empty / duplicate id / bad folds refused named,
 * host-owned and journaled. `crossValidation({name?, op, id?, value?, folds?})` with op
 * "add-example" | "evaluate" | "status". Add-example records id and a finite value (duplicate id refused); evaluate({folds}) splits examples by index mod folds, predicts each fold by the train-fold mean, and reports per-fold MSE plus the mean MSE as scaled integers round(1000*MSE): values 2, 4, 6, 8 with folds 2 give fold MSEs 8000, 8000 and meanMseMilli 8000 (evaluate over empty and bad folds refused). Status reports the examples or empty. Examples carry id:value entries, evaluation history carries meanMseMilli=/folds=/examples= entries.
 * Journaled
 * (`cross-validation-example-added` / `cross-validation-evaluated` / `cross-validation-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, examples, computations}`. Queryable outside
 * the run: `agentts cross-validation list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `CrossValidationRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface CrossValidationSpec {
  name?: string;
  op: "add-example" | "evaluate" | "status";
  id?: string;
  value?: number;
  folds?: number;
}
export interface CrossValidationResult {
  name: string;
  op: "add-example" | "evaluate" | "status";
  status: "example-added" | "evaluated" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  examples: string[];
  computations: string[];
}
export function crossValidation(
  spec: CrossValidationSpec,
): CrossValidationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `crossValidation spec ${JSON.stringify(spec)} is invalid — write crossValidation({ op: "add-example", id: "e1", value: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("crossValidation", withTrapSite(toJsonValue(spec, "crossValidation arg"), captureTrapSite())) as CrossValidationResult;
}


// ------------------------------------------------------- confusion-matrix
/**
 * ConfusionMatrix trap (PM sequence 2026-12-23x
 * slice 2): durable named add-example/compute/status, exact TP/FP/TN/FN + precision/recall/F1 (scaled integers) so an agent sees which error class dominates instead of one accuracy number, compute-over-empty / duplicate id / bad label refused named,
 * host-owned and journaled. `confusionMatrix({name?, op, id?, actual?, predicted?})` with op
 * "add-example" | "compute" | "status". Add-example records id, actual label (0/1) and predicted label (0/1; duplicate id refused); compute reports exact TP/FP/TN/FN counts plus precision/recall/F1/accuracy as scaled integers round(1000*x), zero denominators scoring 0: TP=3, FP=1, TN=2, FN=1 gives precisionMilli=recallMilli=f1Milli=750 and accuracyMilli=714 (compute over empty refused). Status reports the examples or empty. Examples carry id:actual:predicted entries, computation history carries tp=/fp=/tn=/fn=/f1Milli= entries.
 * Journaled
 * (`confusion-matrix-example-added` / `confusion-matrix-computed` / `confusion-matrix-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, examples, computations}`. Queryable outside
 * the run: `agentts confusion-matrix list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ConfusionMatrixRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ConfusionMatrixSpec {
  name?: string;
  op: "add-example" | "compute" | "status";
  id?: string;
  actual?: number;
  predicted?: number;
}
export interface ConfusionMatrixResult {
  name: string;
  op: "add-example" | "compute" | "status";
  status: "example-added" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  examples: string[];
  computations: string[];
}
export function confusionMatrix(
  spec: ConfusionMatrixSpec,
): ConfusionMatrixResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `confusionMatrix spec ${JSON.stringify(spec)} is invalid — write confusionMatrix({ op: "add-example", id: "tp1", actual: 1, predicted: 1 })`,
    );
  }
  return trapAndRefreshBoundLocals("confusionMatrix", withTrapSite(toJsonValue(spec, "confusionMatrix arg"), captureTrapSite())) as ConfusionMatrixResult;
}


// ------------------------------------------------------- boyer-moore-majority
/**
 * BoyerMooreMajority trap (PM sequence 2026-12-23x
 * slice 3): durable named configure/compute/status, exact majority vote (candidate + verification count, strict > n/2) so an agent finds consensus among many sampled answers in O(1) memory, reconfigure / compute-before-configure / empty votes refused named,
 * host-owned and journaled. `boyerMooreMajority({name?, op, votes?})` with op
 * "configure" | "compute" | "status". Configure records 1..64 votes (empty votes refused, reconfigure refused); compute runs Boyer-Moore candidate elimination in O(1) memory then a verification count, reporting candidate, count, n and majority=1 only when count is strictly over n/2: votes a,b,a,c,a,b,a give candidate=a count=4 n=7 majority=1, and a,b,c gives candidate=c count=1 majority=0 (compute before configure refused). Status reports the config or empty. Config carries a votes= entry, computation history carries candidate=/count=/n=/majority= entries.
 * Journaled
 * (`boyer-moore-majority-configured` / `boyer-moore-majority-computed` / `boyer-moore-majority-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts boyer-moore-majority list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `BoyerMooreMajorityRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BoyerMooreMajoritySpec {
  name?: string;
  op: "configure" | "compute" | "status";
  votes?: string[];
}
export interface BoyerMooreMajorityResult {
  name: string;
  op: "configure" | "compute" | "status";
  status: "configured" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function boyerMooreMajority(
  spec: BoyerMooreMajoritySpec,
): BoyerMooreMajorityResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `boyerMooreMajority spec ${JSON.stringify(spec)} is invalid — write boyerMooreMajority({ op: "configure", votes: ["a", "b", "a"] })`,
    );
  }
  return trapAndRefreshBoundLocals("boyerMooreMajority", withTrapSite(toJsonValue(spec, "boyerMooreMajority arg"), captureTrapSite())) as BoyerMooreMajorityResult;
}


// ------------------------------------------------------- max-subarray
/**
 * MaxSubarray trap (PM sequence 2026-12-23x
 * slice 4): durable named configure/compute/status, exact Kadane maximum subarray (sum + start/end indices, earliest tie-break) so an agent finds the best contiguous window in a metric series, reconfigure / compute-before-configure / empty series refused named,
 * host-owned and journaled. `maxSubarray({name?, op, series?})` with op
 * "configure" | "compute" | "status". Configure records a series of 1..64 finite numbers (empty series refused, reconfigure refused); compute runs Kadane's algorithm reporting the maximum subarray sum with start/end indices, earliest window winning ties: -2,1,-3,4,-1,2,1,-5,4 gives sum=6 start=3 end=6 (compute before configure refused). Status reports the config or empty. Config carries a series= entry, computation history carries sum=/start=/end= entries.
 * Journaled
 * (`max-subarray-configured` / `max-subarray-computed` / `max-subarray-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts max-subarray list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `MaxSubarrayRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface MaxSubarraySpec {
  name?: string;
  op: "configure" | "compute" | "status";
  series?: number[];
}
export interface MaxSubarrayResult {
  name: string;
  op: "configure" | "compute" | "status";
  status: "configured" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function maxSubarray(
  spec: MaxSubarraySpec,
): MaxSubarrayResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `maxSubarray spec ${JSON.stringify(spec)} is invalid — write maxSubarray({ op: "configure", series: [-2, 1, -3, 4] })`,
    );
  }
  return trapAndRefreshBoundLocals("maxSubarray", withTrapSite(toJsonValue(spec, "maxSubarray arg"), captureTrapSite())) as MaxSubarrayResult;
}


// ------------------------------------------------------- manacher-palindrome
/**
 * ManacherPalindrome trap (PM sequence 2026-12-23x
 * slice 5): durable named configure/compute/status, exact longest palindromic substring (Manacher radii, earliest tie-break) so an agent finds mirrored structure in text/sequences in linear time, reconfigure / compute-before-configure / empty text refused named,
 * host-owned and journaled. `manacherPalindrome({name?, op, text?})` with op
 * "configure" | "compute" | "status". Configure records text of 1..128 chars [A-Za-z0-9_-] (empty text refused, reconfigure refused); compute runs Manacher's linear-time radii scan reporting the longest palindromic substring with start/end/length, earliest span winning ties: babad gives palindrome=bab start=0 end=2 length=3 (compute before configure refused). Status reports the config or empty. Config carries a text= entry, computation history carries palindrome=/start=/end=/length= entries.
 * Journaled
 * (`manacher-palindrome-configured` / `manacher-palindrome-computed` / `manacher-palindrome-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts manacher-palindrome list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ManacherPalindromeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ManacherPalindromeSpec {
  name?: string;
  op: "configure" | "compute" | "status";
  text?: string;
}
export interface ManacherPalindromeResult {
  name: string;
  op: "configure" | "compute" | "status";
  status: "configured" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function manacherPalindrome(
  spec: ManacherPalindromeSpec,
): ManacherPalindromeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `manacherPalindrome spec ${JSON.stringify(spec)} is invalid — write manacherPalindrome({ op: "configure", text: "babad" })`,
    );
  }
  return trapAndRefreshBoundLocals("manacherPalindrome", withTrapSite(toJsonValue(spec, "manacherPalindrome arg"), captureTrapSite())) as ManacherPalindromeResult;
}


// ------------------------------------------------------- range-minimum-query
/**
 * RangeMinimumQuery trap (PM sequence 2026-12-23x
 * slice 6): durable named configure/query/status, exact sparse-table RMQ (value + earliest index) so an agent answers many window-minimum queries over a metric series in O(1), reconfigure / query-before-configure / bad range refused named,
 * host-owned and journaled. `rangeMinimumQuery({name?, op, series?, lo?, hi?})` with op
 * "configure" | "query" | "status". Configure records a series of 1..64 finite numbers (empty series refused, reconfigure refused); query({lo, hi}) answers the inclusive window minimum from a sparse table in O(1), reporting value plus earliest index: series 5,2,8,1,9,3 query 0..5 gives min=1 index=3 and query 1..2 gives min=2 index=1 (query before configure and bad range refused). Status reports the config or empty. Config carries a series= entry, query history carries min=/index=/lo=/hi= entries.
 * Journaled
 * (`range-minimum-query-configured` / `range-minimum-query-queried` / `range-minimum-query-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts range-minimum-query list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `RangeMinimumQueryRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface RangeMinimumQuerySpec {
  name?: string;
  op: "configure" | "query" | "status";
  series?: number[];
  lo?: number;
  hi?: number;
}
export interface RangeMinimumQueryResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function rangeMinimumQuery(
  spec: RangeMinimumQuerySpec,
): RangeMinimumQueryResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `rangeMinimumQuery spec ${JSON.stringify(spec)} is invalid — write rangeMinimumQuery({ op: "configure", series: [5, 2, 8, 1] })`,
    );
  }
  return trapAndRefreshBoundLocals("rangeMinimumQuery", withTrapSite(toJsonValue(spec, "rangeMinimumQuery arg"), captureTrapSite())) as RangeMinimumQueryResult;
}


// ------------------------------------------------------- linear-programming
/**
 * LinearProgramming trap (PM sequence 2026-12-23x
 * slice 7): durable named configure/solve/status, exact bounded 2-variable LP optimum over constraint vertices (scaled integers, infeasible/unbounded refused named) so an agent allocates two scarce resources optimally instead of guessing, reconfigure / solve-before-configure / bad constraint refused named,
 * host-owned and journaled. `linearProgramming({name?, op, cx?, cy?, constraints?})` with op
 * "configure" | "solve" | "status". Configure records objective coefficients cx, cy and 1..16 constraints as "a,b,c" strings meaning a*x+b*y<=c with x,y>=0 (bad constraint refused, reconfigure refused); solve enumerates constraint/axis vertices, refuses infeasible or unbounded programs named, and reports the optimum as scaled integers round(1000*x): maximize 3x+2y subject to x+y<=4, 2x+y<=5 gives objectiveMilli=9000 xMilli=1000 yMilli=3000 (solve before configure refused). Status reports the config or empty. Config carries a cx=/cy=/constraints= entry, solution history carries objectiveMilli=/xMilli=/yMilli= entries.
 * Journaled
 * (`linear-programming-configured` / `linear-programming-solved` / `linear-programming-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts linear-programming list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `LinearProgrammingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface LinearProgrammingSpec {
  name?: string;
  op: "configure" | "solve" | "status";
  cx?: number;
  cy?: number;
  constraints?: string[];
}
export interface LinearProgrammingResult {
  name: string;
  op: "configure" | "solve" | "status";
  status: "configured" | "solved" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function linearProgramming(
  spec: LinearProgrammingSpec,
): LinearProgrammingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `linearProgramming spec ${JSON.stringify(spec)} is invalid — write linearProgramming({ op: "configure", cx: 3, cy: 2, constraints: ["1,1,4", "2,1,5"] })`,
    );
  }
  return trapAndRefreshBoundLocals("linearProgramming", withTrapSite(toJsonValue(spec, "linearProgramming arg"), captureTrapSite())) as LinearProgrammingResult;
}

// ------------------------------------------------------- binary-heap
/**
 * BinaryHeap trap (PM sequence 2026-12-23y
 * slice 1): durable named configure/extract/status, exact min-heap extraction order (value + earliest-index tie-break, heap invariant journaled) so an agent drains a priority frontier deterministically instead of re-sorting, reconfigure / extract-before-configure / empty heap refused named,
 * host-owned and journaled. `binaryHeap({name?, op, values?})` with op
 * "configure" | "extract" | "status". Configure records 1..64 integer values and builds a min-heap by sift-up insertion, comparing (value, original index) so ties extract earliest first (bad values refused, reconfigure refused); extract removes the minimum and sifts the last entry down: values [7,3,9,3,1,8] heap to 1@4,3@1,8@5,7@0,3@3,9@2 and extract gives value=1 index=4 remaining=5 (extract before configure and empty heap refused). Status reports the heap entries or empty. Config carries a heap= entry of value@index entries in heap order, extraction history carries extracted=/remaining= entries.
 * Journaled
 * (`binary-heap-configured` / `binary-heap-extracted` / `binary-heap-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts binary-heap list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `BinaryHeapRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BinaryHeapSpec {
  name?: string;
  op: "configure" | "extract" | "status";
  values?: number[];
}
export interface BinaryHeapResult {
  name: string;
  op: "configure" | "extract" | "status";
  status: "configured" | "extracted" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function binaryHeap(
  spec: BinaryHeapSpec,
): BinaryHeapResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `binaryHeap spec ${JSON.stringify(spec)} is invalid — write binaryHeap({ op: "configure", values: [7, 3, 9, 3, 1, 8] })`,
    );
  }
  return trapAndRefreshBoundLocals("binaryHeap", withTrapSite(toJsonValue(spec, "binaryHeap arg"), captureTrapSite())) as BinaryHeapResult;
}

// ------------------------------------------------------- skip-list
/**
 * SkipList trap (PM sequence 2026-12-23y
 * slice 2): durable named configure/search/status, exact deterministic-level skip-list search (found value or named absent, levels derived from key hash) so an agent gets ordered lookup with predictable structure instead of linear scans, reconfigure / search-before-configure / duplicate key refused named,
 * host-owned and journaled. `skipList({name?, op, keys?, key?})` with op
 * "configure" | "search" | "status". Configure records 1..64 unique integer keys, stored sorted, each with a deterministic level 1..4 derived from the key hash (level = 1 + trailing zero bits of (key*2654435761)>>>0, capped at 4; duplicate key and bad keys refused, reconfigure refused); search reports found with the key level or named absent: keys [10,20,30,40,50,60,70,80] give levels 10:2,20:3,30:2,40:4,50:2,60:3,70:2,80:4, search 40 is found at level 4 and search 45 is absent (search before configure refused). Status reports the level entries or empty. Config carries keys= and levels= entries, search history carries key=/found=/level= entries.
 * Journaled
 * (`skip-list-configured` / `skip-list-searched` / `skip-list-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts skip-list list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `SkipListRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SkipListSpec {
  name?: string;
  op: "configure" | "search" | "status";
  keys?: number[];
  key?: number;
}
export interface SkipListResult {
  name: string;
  op: "configure" | "search" | "status";
  status: "configured" | "found" | "absent" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function skipList(
  spec: SkipListSpec,
): SkipListResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `skipList spec ${JSON.stringify(spec)} is invalid — write skipList({ op: "configure", keys: [10, 20, 30, 40] })`,
    );
  }
  return trapAndRefreshBoundLocals("skipList", withTrapSite(toJsonValue(spec, "skipList arg"), captureTrapSite())) as SkipListResult;
}

// ------------------------------------------------------- treap
/**
 * Treap trap (PM sequence 2026-12-23y
 * slice 3): durable named configure/search/status, exact deterministic-priority treap (BST order + heap priority, inorder exact) so an agent keeps an ordered set balanced without a database, reconfigure / search-before-configure / duplicate key refused named,
 * host-owned and journaled. `treap({name?, op, keys?, key?})` with op
 * "configure" | "search" | "status". Configure records 1..64 unique integer keys inserted in the given order into a treap whose priority is deterministic, ((key*2654435761)>>>0)%1000, smaller priority higher, rotations restoring heap order (duplicate key and bad keys refused, reconfigure refused); search reports found with the node depth or named absent: keys [50,30,70,20,40,60,80] give root 50 and inorder 20,30,40,50,60,70,80, search 40 is found at depth 1 and search 45 is absent (search before configure refused). Status reports the inorder keys or empty. Config carries keys=/inorder=/root= entries, search history carries key=/found=/depth= entries.
 * Journaled
 * (`treap-configured` / `treap-searched` / `treap-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts treap list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `TreapRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface TreapSpec {
  name?: string;
  op: "configure" | "search" | "status";
  keys?: number[];
  key?: number;
}
export interface TreapResult {
  name: string;
  op: "configure" | "search" | "status";
  status: "configured" | "found" | "absent" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function treap(
  spec: TreapSpec,
): TreapResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `treap spec ${JSON.stringify(spec)} is invalid — write treap({ op: "configure", keys: [50, 30, 70, 20] })`,
    );
  }
  return trapAndRefreshBoundLocals("treap", withTrapSite(toJsonValue(spec, "treap arg"), captureTrapSite())) as TreapResult;
}

// ------------------------------------------------------- binary-lifting-lca
/**
 * BinaryLiftingLca trap (PM sequence 2026-12-23y
 * slice 4): durable named configure/query/status, exact lowest-common-ancestor via binary lifting (depth + ancestor table) so an agent answers hierarchy/lineage questions in log time instead of walking parents, reconfigure / query-before-configure / unknown node refused named,
 * host-owned and journaled. `binaryLiftingLca({name?, op, parents?, a?, b?})` with op
 * "configure" | "query" | "status". Configure records 1..64 "node:parent" strings with exactly one "node:-" root, known parents and no cycles, computing each node depth (bad parents refused, reconfigure refused); query builds the binary-lifting ancestor table (up[k][v] = 2^k-th ancestor) and lifts both nodes to their lowest common ancestor: parents a:-,b:a,c:a,d:b,e:b,f:c give depths a:0,b:1,c:1,d:2,e:2,f:2 and query d,f gives lca=a depth=0 (query before configure and unknown node refused). Status reports the depth entries or empty. Config carries parents= and depths= entries, query history carries a=/b=/lca=/depth= entries.
 * Journaled
 * (`binary-lifting-lca-configured` / `binary-lifting-lca-queried` / `binary-lifting-lca-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts binary-lifting-lca list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `BinaryLiftingLcaRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BinaryLiftingLcaSpec {
  name?: string;
  op: "configure" | "query" | "status";
  parents?: string[];
  a?: string;
  b?: string;
}
export interface BinaryLiftingLcaResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function binaryLiftingLca(
  spec: BinaryLiftingLcaSpec,
): BinaryLiftingLcaResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `binaryLiftingLca spec ${JSON.stringify(spec)} is invalid — write binaryLiftingLca({ op: "configure", parents: ["a:-", "b:a", "c:a"] })`,
    );
  }
  return trapAndRefreshBoundLocals("binaryLiftingLca", withTrapSite(toJsonValue(spec, "binaryLiftingLca arg"), captureTrapSite())) as BinaryLiftingLcaResult;
}

// ------------------------------------------------------- eulerian-path
/**
 * EulerianPath trap (PM sequence 2026-12-23y
 * slice 5): durable named configure/compute/status, exact Eulerian trail (Hierholzer, deterministic edge order, disconnected/odd-degree refused named) so an agent routes one pass over every edge instead of backtracking blindly, reconfigure / compute-before-configure / no-trail refused named,
 * host-owned and journaled. `eulerianPath({name?, op, edges?})` with op
 * "configure" | "compute" | "status". Configure records 1..64 undirected edges as "a-b" strings (bad edge refused, reconfigure refused); compute runs Hierholzer with adjacency in sorted order starting at the smallest odd-degree node (or smallest node for a circuit), refusing named when the odd-degree count is not 0 or 2 or the edges are disconnected: edges a-b,b-c,c-d,d-a,a-c give the trail a,b,c,a,d,c covering all 5 edges (compute before configure refused). Status reports the edges or empty. Config carries an edges= entry, trail history carries a trail= entry.
 * Journaled
 * (`eulerian-path-configured` / `eulerian-path-computed` / `eulerian-path-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts eulerian-path list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `EulerianPathRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface EulerianPathSpec {
  name?: string;
  op: "configure" | "compute" | "status";
  edges?: string[];
}
export interface EulerianPathResult {
  name: string;
  op: "configure" | "compute" | "status";
  status: "configured" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function eulerianPath(
  spec: EulerianPathSpec,
): EulerianPathResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `eulerianPath spec ${JSON.stringify(spec)} is invalid — write eulerianPath({ op: "configure", edges: ["a-b", "b-c", "c-a"] })`,
    );
  }
  return trapAndRefreshBoundLocals("eulerianPath", withTrapSite(toJsonValue(spec, "eulerianPath arg"), captureTrapSite())) as EulerianPathResult;
}

// ------------------------------------------------------- bridges
/**
 * Bridges trap (PM sequence 2026-12-23y
 * slice 6): durable named configure/compute/status, exact bridge edges via DFS lowlink (sorted edge list) so an agent finds single points of failure in a dependency graph before cutting them, reconfigure / compute-before-configure / self-loop refused named,
 * host-owned and journaled. `bridges({name?, op, edges?})` with op
 * "configure" | "compute" | "status". Configure records 1..64 undirected edges as "a-b" strings, normalized and unique (self-loop, duplicate edge and bad edge refused, reconfigure refused); compute runs DFS lowlink over sorted adjacency and reports the sorted bridge edges whose removal disconnects the graph: edges a-b,b-c,c-a,c-d,d-e give bridges c-d,d-e (compute before configure refused). Status reports the edges or empty. Config carries an edges= entry, bridge history carries a bridges= entry.
 * Journaled
 * (`bridges-configured` / `bridges-computed` / `bridges-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts bridges list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `BridgesRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BridgesSpec {
  name?: string;
  op: "configure" | "compute" | "status";
  edges?: string[];
}
export interface BridgesResult {
  name: string;
  op: "configure" | "compute" | "status";
  status: "configured" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function bridges(
  spec: BridgesSpec,
): BridgesResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `bridges spec ${JSON.stringify(spec)} is invalid — write bridges({ op: "configure", edges: ["a-b", "b-c", "c-a", "c-d"] })`,
    );
  }
  return trapAndRefreshBoundLocals("bridges", withTrapSite(toJsonValue(spec, "bridges arg"), captureTrapSite())) as BridgesResult;
}

// ------------------------------------------------------- chinese-remainder
/**
 * ChineseRemainder trap (PM sequence 2026-12-23y
 * slice 7): durable named configure/solve/status, exact CRT solution (smallest non-negative x + combined modulus, non-coprime moduli refused named) so an agent reconciles periodic schedules/congruences instead of brute force, reconfigure / solve-before-configure / bad modulus refused named,
 * host-owned and journaled. `chineseRemainder({name?, op, residues?, moduli?})` with op
 * "configure" | "solve" | "status". Configure records 1..6 congruences as equal-length residues/moduli arrays, residues normalized into [0, modulus) (bad modulus and length mismatch refused, reconfigure refused); solve checks pairwise coprime moduli (non-coprime refused named) and combines them by the Chinese remainder theorem into the smallest non-negative x with the combined modulus: x = 2 (mod 3), 3 (mod 5), 2 (mod 7) gives x=23 modulus=105 (solve before configure refused). Status reports the congruences or empty. Config carries residues= and moduli= entries, solution history carries x=/modulus= entries.
 * Journaled
 * (`chinese-remainder-configured` / `chinese-remainder-solved` / `chinese-remainder-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts chinese-remainder list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ChineseRemainderRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ChineseRemainderSpec {
  name?: string;
  op: "configure" | "solve" | "status";
  residues?: number[];
  moduli?: number[];
}
export interface ChineseRemainderResult {
  name: string;
  op: "configure" | "solve" | "status";
  status: "configured" | "solved" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function chineseRemainder(
  spec: ChineseRemainderSpec,
): ChineseRemainderResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `chineseRemainder spec ${JSON.stringify(spec)} is invalid — write chineseRemainder({ op: "configure", residues: [2, 3, 2], moduli: [3, 5, 7] })`,
    );
  }
  return trapAndRefreshBoundLocals("chineseRemainder", withTrapSite(toJsonValue(spec, "chineseRemainder arg"), captureTrapSite())) as ChineseRemainderResult;
}

// ------------------------------------------------------- miller-rabin
/**
 * MillerRabin trap (PM sequence 2026-12-23z
 * slice 1): durable named configure/compute/status, exact deterministic primality verdicts for configured candidates (strong pseudoprimes 561/2047 caught composite, primes named) so an agent validates prime parameters instead of trusting probable-prime guesses, reconfigure / compute-before-configure / bad candidate refused named,
 * host-owned and journaled. `millerRabin({name?, op, candidates?})` with op
 * "configure" | "compute" | "status". Configure records 1..8 candidates (integers 0..2000000000; bad candidate and reconfigure refused); compute runs deterministic Miller-Rabin (bases 2/7/61, exact below 2^32) over each candidate: 561 and 2047 are composite (Carmichael / strong pseudoprime caught), 97 and 7919 are prime, primes=2 (compute before configure refused). Status reports the candidates or empty. Config carries a candidates= entry, computation history carries primes=/tested= entries.
 * Journaled
 * (`miller-rabin-configured` / `miller-rabin-computed` / `miller-rabin-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts miller-rabin list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `MillerRabinRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface MillerRabinSpec {
  name?: string;
  op: "configure" | "compute" | "status";
  candidates?: number[];
}
export interface MillerRabinResult {
  name: string;
  op: "configure" | "compute" | "status";
  status: "configured" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function millerRabin(
  spec: MillerRabinSpec,
): MillerRabinResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `millerRabin spec ${JSON.stringify(spec)} is invalid — write millerRabin({ op: "configure", candidates: [561, 2047, 97, 7919] })`,
    );
  }
  return trapAndRefreshBoundLocals("millerRabin", withTrapSite(toJsonValue(spec, "millerRabin arg"), captureTrapSite())) as MillerRabinResult;
}

// ------------------------------------------------------- extended-euclid
/**
 * ExtendedEuclid trap (PM sequence 2026-12-23z
 * slice 2): durable named configure/solve/status, exact gcd + Bezout coefficients (a*x+b*y=gcd identity journaled) so an agent gets modular arithmetic foundations exact, reconfigure / solve-before-configure / zero input refused named,
 * host-owned and journaled. `extendedEuclid({name?, op, a?, b?})` with op
 * "configure" | "solve" | "status". Configure records positive integers a and b (zero input and reconfigure refused); solve runs the extended Euclidean algorithm: a=240, b=46 gives gcd=2 with Bezout coefficients x=-9, y=47, and 240*-9+46*47=2 journaled (solve before configure refused). Status reports the inputs or empty. Config carries a= and b= entries, solution history carries gcd=/x=/y= entries.
 * Journaled
 * (`extended-euclid-configured` / `extended-euclid-solved` / `extended-euclid-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts extended-euclid list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ExtendedEuclidRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ExtendedEuclidSpec {
  name?: string;
  op: "configure" | "solve" | "status";
  a?: number;
  b?: number;
}
export interface ExtendedEuclidResult {
  name: string;
  op: "configure" | "solve" | "status";
  status: "configured" | "solved" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function extendedEuclid(
  spec: ExtendedEuclidSpec,
): ExtendedEuclidResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `extendedEuclid spec ${JSON.stringify(spec)} is invalid — write extendedEuclid({ op: "configure", a: 240, b: 46 })`,
    );
  }
  return trapAndRefreshBoundLocals("extendedEuclid", withTrapSite(toJsonValue(spec, "extendedEuclid arg"), captureTrapSite())) as ExtendedEuclidResult;
}

// ------------------------------------------------------- modular-inverse
/**
 * ModularInverse trap (PM sequence 2026-12-23z
 * slice 3): durable named configure/solve/status, exact inverse of a mod m when coprime (a*inv mod m = 1 journaled), non-coprime refused named, reconfigure / solve-before-configure refused named,
 * host-owned and journaled. `modularInverse({name?, op, a?, modulus?})` with op
 * "configure" | "solve" | "status". Configure records a and modulus (bad modulus and reconfigure refused); solve checks gcd(a, modulus) = 1 (non-coprime refused named) and returns the exact inverse by extended Euclid: a=17, modulus=3120 gives inv=2753, and 17*2753 mod 3120 = 1 journaled (solve before configure refused). Status reports the inputs or empty. Config carries a= and modulus= entries, solution history carries inv=/a=/modulus= entries.
 * Journaled
 * (`modular-inverse-configured` / `modular-inverse-solved` / `modular-inverse-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts modular-inverse list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ModularInverseRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ModularInverseSpec {
  name?: string;
  op: "configure" | "solve" | "status";
  a?: number;
  modulus?: number;
}
export interface ModularInverseResult {
  name: string;
  op: "configure" | "solve" | "status";
  status: "configured" | "solved" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function modularInverse(
  spec: ModularInverseSpec,
): ModularInverseResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `modularInverse spec ${JSON.stringify(spec)} is invalid — write modularInverse({ op: "configure", a: 17, modulus: 3120 })`,
    );
  }
  return trapAndRefreshBoundLocals("modularInverse", withTrapSite(toJsonValue(spec, "modularInverse arg"), captureTrapSite())) as ModularInverseResult;
}

// ------------------------------------------------------- sieve
/**
 * Sieve trap (PM sequence 2026-12-23z
 * slice 4): durable named configure/compute/status, exact prime list/count/sum up to configured limit (Sieve of Eratosthenes) so an agent enumerates primes deterministically, reconfigure / compute-before-configure / bad limit refused named,
 * host-owned and journaled. `sieve({name?, op, limit?})` with op
 * "configure" | "compute" | "status". Configure records a limit (bad limit and reconfigure refused); compute runs the Sieve of Eratosthenes: limit=50 gives the 15 primes 2..47 with sum=328 (compute before configure refused). Status reports the limit or empty. Config carries a limit= entry, computation history carries count=/sum=/limit= entries.
 * Journaled
 * (`sieve-configured` / `sieve-computed` / `sieve-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts sieve list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `SieveRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SieveSpec {
  name?: string;
  op: "configure" | "compute" | "status";
  limit?: number;
}
export interface SieveResult {
  name: string;
  op: "configure" | "compute" | "status";
  status: "configured" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function sieve(
  spec: SieveSpec,
): SieveResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `sieve spec ${JSON.stringify(spec)} is invalid — write sieve({ op: "configure", limit: 50 })`,
    );
  }
  return trapAndRefreshBoundLocals("sieve", withTrapSite(toJsonValue(spec, "sieve arg"), captureTrapSite())) as SieveResult;
}

// ------------------------------------------------------- z-algorithm
/**
 * ZAlgorithm trap (PM sequence 2026-12-23z
 * slice 5): durable named configure/compute/status, exact Z-array for configured text so an agent finds pattern occurrences in linear time, reconfigure / compute-before-configure / empty text refused named,
 * host-owned and journaled. `zAlgorithm({name?, op, text?})` with op
 * "configure" | "compute" | "status". Configure records a text (empty text and reconfigure refused); compute returns the exact Z-array in linear time: text=aabaab gives z=0|1|0|3|1|0 with maxZ=3 (compute before configure refused). Status reports the text or empty. Config carries a text= entry, computation history carries a z= entry.
 * Journaled
 * (`z-algorithm-configured` / `z-algorithm-computed` / `z-algorithm-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts z-algorithm list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ZAlgorithmRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ZAlgorithmSpec {
  name?: string;
  op: "configure" | "compute" | "status";
  text?: string;
}
export interface ZAlgorithmResult {
  name: string;
  op: "configure" | "compute" | "status";
  status: "configured" | "computed" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function zAlgorithm(
  spec: ZAlgorithmSpec,
): ZAlgorithmResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `zAlgorithm spec ${JSON.stringify(spec)} is invalid — write zAlgorithm({ op: "configure", text: "aabaab" })`,
    );
  }
  return trapAndRefreshBoundLocals("zAlgorithm", withTrapSite(toJsonValue(spec, "zAlgorithm arg"), captureTrapSite())) as ZAlgorithmResult;
}

// ------------------------------------------------------- avl-tree
/**
 * AvlTree trap (PM sequence 2026-12-23z
 * slice 6): durable named configure/search/status, exact balanced BST from inserted keys (rotations, inorder + root/height journaled, search hit/miss exact) so an agent keeps ordered lookup balanced, reconfigure / search-before-configure / duplicate key refused named,
 * host-owned and journaled. `avlTree({name?, op, keys?, key?})` with op
 * "configure" | "search" | "status". Configure inserts 1..16 keys in order into an AVL tree with rotations (duplicate key and reconfigure refused): keys 10,20,30,40,50,25 give root=30, height=3, inorder 10|20|25|30|40|50; search reports found/absent exact (search before configure refused). Status reports the inorder or empty. Config carries keys=/root=/height=/inorder= entries, search history carries search=key:found|absent entries.
 * Journaled
 * (`avl-tree-configured` / `avl-tree-searched` / `avl-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts avl-tree list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `AvlTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface AvlTreeSpec {
  name?: string;
  op: "configure" | "search" | "status";
  keys?: number[];
  key?: number;
}
export interface AvlTreeResult {
  name: string;
  op: "configure" | "search" | "status";
  status: "configured" | "found" | "absent" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function avlTree(
  spec: AvlTreeSpec,
): AvlTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `avlTree spec ${JSON.stringify(spec)} is invalid — write avlTree({ op: "configure", keys: [10, 20, 30, 40, 50, 25] })`,
    );
  }
  return trapAndRefreshBoundLocals("avlTree", withTrapSite(toJsonValue(spec, "avlTree arg"), captureTrapSite())) as AvlTreeResult;
}

// ------------------------------------------------------- cuckoo-hashing
/**
 * CuckooHashing trap (PM sequence 2026-12-23z
 * slice 7): durable named configure/search/status, exact two-table cuckoo placement with bounded eviction chain (placement journaled, search hit/miss exact, cycle/overflow refused named) so an agent gets worst-case O(1) lookup, reconfigure / search-before-configure / duplicate key refused named,
 * host-owned and journaled. `cuckooHashing({name?, op, keys?, size?, key?})` with op
 * "configure" | "search" | "status". Configure places 1..12 keys into two tables of the configured size (h1 = key mod size, h2 = floor(key/size) mod size) with a bounded eviction chain (duplicate key, cycle/overflow, and reconfigure refused): keys 10,22,32,15,7 at size=5 give table1=15|-|7|-|-, table2=-|32|10|-|22, evictions=3; search checks both slots, found/absent exact (search before configure refused). Status reports the placement or empty. Config carries keys=/size=/table1=/table2=/evictions= entries, search history carries search=key:found|absent entries.
 * Journaled
 * (`cuckoo-hashing-configured` / `cuckoo-hashing-searched` / `cuckoo-hashing-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts cuckoo-hashing list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `CuckooHashingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface CuckooHashingSpec {
  name?: string;
  op: "configure" | "search" | "status";
  keys?: number[];
  size?: number;
  key?: number;
}
export interface CuckooHashingResult {
  name: string;
  op: "configure" | "search" | "status";
  status: "configured" | "found" | "absent" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function cuckooHashing(
  spec: CuckooHashingSpec,
): CuckooHashingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `cuckooHashing spec ${JSON.stringify(spec)} is invalid — write cuckooHashing({ op: "configure", keys: [10, 22, 32, 15, 7], size: 5 })`,
    );
  }
  return trapAndRefreshBoundLocals("cuckooHashing", withTrapSite(toJsonValue(spec, "cuckooHashing arg"), captureTrapSite())) as CuckooHashingResult;
}

// ------------------------------------------------------- shamir-secret-sharing
/**
 * ShamirSecretSharing trap (PM sequence 2026-12-24a
 * slice 1): durable named configure/recover/status, exact threshold recovery over a prime field (shares journaled, any k of n recover the secret exactly, k-1 / duplicate / tampered share refused named) so an agent splits credentials without a single point of compromise, reconfigure / recover-before-configure refused named,
 * host-owned and journaled. `shamirSecretSharing({name?, op, secret?, threshold?, count?, coefficients?, shares?, values?})` with op
 * "configure" | "recover" | "status". Configure splits secret (0..256) over GF(257) with the configured coefficients into count shares at x=1..count (secret 42, threshold 3, coefficients 17/29 give shares 1:88|2:192|3:97|4:60|5:81); recover Lagrange-interpolates any threshold shares at x=0 exactly (below-threshold, duplicate, unknown, and tampered-value shares refused; recover before configure refused). Status reports the shares or empty. Config carries secret=/threshold=/count=/shares= entries, recover history carries recover=shares:secret entries.
 * Journaled
 * (`shamir-secret-sharing-configured` / `shamir-secret-sharing-recovered` / `shamir-secret-sharing-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts shamir-secret-sharing list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ShamirSecretSharingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ShamirSecretSharingSpec {
  name?: string;
  op: "configure" | "recover" | "status";
  secret?: number;
  threshold?: number;
  count?: number;
  coefficients?: number[];
  shares?: number[];
  values?: number[];
}
export interface ShamirSecretSharingResult {
  name: string;
  op: "configure" | "recover" | "status";
  status: "configured" | "recovered" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function shamirSecretSharing(
  spec: ShamirSecretSharingSpec,
): ShamirSecretSharingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `shamirSecretSharing spec ${JSON.stringify(spec)} is invalid — write shamirSecretSharing({ op: "configure", secret: 42, threshold: 3, count: 5, coefficients: [17, 29] })`,
    );
  }
  return trapAndRefreshBoundLocals("shamirSecretSharing", withTrapSite(toJsonValue(spec, "shamirSecretSharing arg"), captureTrapSite())) as ShamirSecretSharingResult;
}

// ------------------------------------------------------- hamming-code
/**
 * HammingCode trap (PM sequence 2026-12-24a
 * slice 2): durable named configure/decode/status, exact Hamming(7,4) encode + single-bit error correction (codeword/syndrome journaled, corrected data exact, double-error/bad codeword refused named) so an agent transmits state over noisy channels recoverably, reconfigure / decode-before-configure refused named,
 * host-owned and journaled. `hammingCode({name?, op, data?, received?})` with op
 * "configure" | "decode" | "status". Configure encodes 4 data bits as a Hamming(7,4) codeword (even parity at positions 1/2/4; data 1011 gives codeword 0110011); decode computes the syndrome of a received 7-bit word, corrects a single flipped bit exactly (0110111 has syndrome 5, corrected back to 0110011, data 1011), reports clean on an exact word, and refuses double errors and bad codewords (decode before configure refused). Status reports the codeword or empty. Config carries data=/codeword= entries, decode history carries decode=received:syndrome:data entries.
 * Journaled
 * (`hamming-code-configured` / `hamming-code-decoded` / `hamming-code-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts hamming-code list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `HammingCodeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface HammingCodeSpec {
  name?: string;
  op: "configure" | "decode" | "status";
  data?: string;
  received?: string;
}
export interface HammingCodeResult {
  name: string;
  op: "configure" | "decode" | "status";
  status: "configured" | "corrected" | "clean" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function hammingCode(
  spec: HammingCodeSpec,
): HammingCodeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `hammingCode spec ${JSON.stringify(spec)} is invalid — write hammingCode({ op: "configure", data: "1011" })`,
    );
  }
  return trapAndRefreshBoundLocals("hammingCode", withTrapSite(toJsonValue(spec, "hammingCode arg"), captureTrapSite())) as HammingCodeResult;
}

// ------------------------------------------------------- crc32
/**
 * Crc32 trap (PM sequence 2026-12-24a
 * slice 3): durable named configure/verify/status, exact CRC-32 (IEEE) checksum of configured payload (known test vector pinned, "123456789" -> 0xCBF43926), mismatch/empty payload refused named, so an agent verifies artifact integrity deterministically, reconfigure / verify-before-configure refused named,
 * host-owned and journaled. `crc32({name?, op, payload?})` with op
 * "configure" | "verify" | "status". Configure checksums the payload with CRC-32 IEEE (reflected polynomial 0xEDB88320; "123456789" gives 0xCBF43926 = 3421780262, the standard check value); verify recomputes over a presented payload and refuses a checksum mismatch named (verify before configure refused). Status reports the checksum or empty. Config carries payload=/crc=/bytes= entries, verify history carries verify=payload:crc entries.
 * Journaled
 * (`crc32-configured` / `crc32-verified` / `crc32-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts crc32 list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `Crc32Refusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface Crc32Spec {
  name?: string;
  op: "configure" | "verify" | "status";
  payload?: string;
}
export interface Crc32Result {
  name: string;
  op: "configure" | "verify" | "status";
  status: "configured" | "verified" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function crc32(
  spec: Crc32Spec,
): Crc32Result {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `crc32 spec ${JSON.stringify(spec)} is invalid — write crc32({ op: "configure", payload: "123456789" })`,
    );
  }
  return trapAndRefreshBoundLocals("crc32", withTrapSite(toJsonValue(spec, "crc32 arg"), captureTrapSite())) as Crc32Result;
}

// ------------------------------------------------------- burrows-wheeler
/**
 * BurrowsWheeler trap (PM sequence 2026-12-24a
 * slice 4): durable named configure/invert/status, exact BWT + inverse round-trip for configured text (transform + primary index journaled, inverse reconstructs original exactly, empty/oversize text refused named) so an agent compresses/indexes logs reversibly, reconfigure / invert-before-configure refused named,
 * host-owned and journaled. `burrowsWheeler({name?, op, text?})` with op
 * "configure" | "invert" | "status". Configure computes the Burrows-Wheeler transform of text (1..32 chars; banana gives transform nnbaaa, primary index 3); invert reconstructs the original from the journaled transform + primary index exactly via LF-mapping and refuses if the reconstruction disagrees (invert before configure refused). Status reports the transform or empty. Config carries text=/transform=/index= entries, invert history carries invert=text entries.
 * Journaled
 * (`burrows-wheeler-configured` / `burrows-wheeler-inverted` / `burrows-wheeler-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts burrows-wheeler list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `BurrowsWheelerRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BurrowsWheelerSpec {
  name?: string;
  op: "configure" | "invert" | "status";
  text?: string;
}
export interface BurrowsWheelerResult {
  name: string;
  op: "configure" | "invert" | "status";
  status: "configured" | "inverted" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function burrowsWheeler(
  spec: BurrowsWheelerSpec,
): BurrowsWheelerResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `burrowsWheeler spec ${JSON.stringify(spec)} is invalid — write burrowsWheeler({ op: "configure", text: "banana" })`,
    );
  }
  return trapAndRefreshBoundLocals("burrowsWheeler", withTrapSite(toJsonValue(spec, "burrowsWheeler arg"), captureTrapSite())) as BurrowsWheelerResult;
}

// ------------------------------------------------------- alias-method
/**
 * AliasMethod trap (PM sequence 2026-12-24a
 * slice 5): durable named configure/draw/status, exact Vose alias table for configured weights (probability/alias tables journaled, seeded draws exact and distribution-faithful, zero/negative weight refused named) so an agent samples weighted choices in O(1) reproducibly, reconfigure / draw-before-configure refused named,
 * host-owned and journaled. `aliasMethod({name?, op, weights?, seed?, count?})` with op
 * "configure" | "draw" | "status". Configure builds the Vose alias table for 2..12 positive weights (weights 1/2/3/4 give prob=0.4|0.8|1|0.8, alias=3|3|2|2); draw takes count seeded draws (LCG 1103515245/12345 mod 2^31, column then coin; seed 42, count 8 gives 2|1|1|3|2|3|2|3) exactly reproducibly (draw before configure refused). Status reports the table or empty. Config carries weights=/prob=/alias= entries, draw history carries draw=seed:draws entries.
 * Journaled
 * (`alias-method-configured` / `alias-method-drawn` / `alias-method-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts alias-method list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `AliasMethodRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface AliasMethodSpec {
  name?: string;
  op: "configure" | "draw" | "status";
  weights?: number[];
  seed?: number;
  count?: number;
}
export interface AliasMethodResult {
  name: string;
  op: "configure" | "draw" | "status";
  status: "configured" | "drawn" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function aliasMethod(
  spec: AliasMethodSpec,
): AliasMethodResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `aliasMethod spec ${JSON.stringify(spec)} is invalid — write aliasMethod({ op: "configure", weights: [1, 2, 3, 4] })`,
    );
  }
  return trapAndRefreshBoundLocals("aliasMethod", withTrapSite(toJsonValue(spec, "aliasMethod arg"), captureTrapSite())) as AliasMethodResult;
}

// ------------------------------------------------------- space-saving
/**
 * SpaceSaving trap (PM sequence 2026-12-24a
 * slice 6): durable named configure/query/status, exact SpaceSaving heavy-hitters over a configured stream with bounded counters (top-k + error bounds journaled, true heavy hitters retained, bad k/stream refused named) so an agent finds dominant events in unbounded streams with bounded memory, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `spaceSaving({name?, op, events?, counters?, k?})` with op
 * "configure" | "query" | "status". Configure runs SpaceSaving with the configured bounded counter count over the stream (a b a c a b d a b e a c a b with 3 counters retains a:6:0|b:4:0|c:4:3 as item:count:error, evicting the minimum counter, ties to the lexicographically largest name); query returns the exact top-k with error bounds (query before configure refused). Status reports the retained counters or empty. Config carries events=/counters=/heavy= entries, query history carries query=k:items entries.
 * Journaled
 * (`space-saving-configured` / `space-saving-queried` / `space-saving-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts space-saving list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `SpaceSavingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SpaceSavingSpec {
  name?: string;
  op: "configure" | "query" | "status";
  events?: string[];
  counters?: number;
  k?: number;
}
export interface SpaceSavingResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function spaceSaving(
  spec: SpaceSavingSpec,
): SpaceSavingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `spaceSaving spec ${JSON.stringify(spec)} is invalid — write spaceSaving({ op: "configure", events: ["a", "b", "a"], counters: 3 })`,
    );
  }
  return trapAndRefreshBoundLocals("spaceSaving", withTrapSite(toJsonValue(spec, "spaceSaving arg"), captureTrapSite())) as SpaceSavingResult;
}

// ------------------------------------------------------- rendezvous-hashing
/**
 * RendezvousHashing trap (PM sequence 2026-12-24a
 * slice 7): durable named configure/assign/status, exact highest-random-weight node selection for configured keys/nodes (assignments journaled, removing a node remaps only its keys, duplicate node/empty set refused named) so an agent shards work with minimal reshuffle, reconfigure / assign-before-configure refused named,
 * host-owned and journaled. `rendezvousHashing({name?, op, nodes?, keys?, without?})` with op
 * "configure" | "assign" | "status". Configure assigns each key to its highest-random-weight node (FNV-1a 32 of key:node; nodes east/west/north assign alpha:north|beta:east|gamma:north|delta:east|epsilon:north|zeta:west); assign with a removed node recomputes over the survivors and remaps only that node's keys (without west, only zeta moves west->north, the other five assignments exact unchanged; assign before configure refused). Status reports the assignments or empty. Config carries nodes=/keys=/assign= entries, assign history carries assign=without:remapped entries.
 * Journaled
 * (`rendezvous-hashing-configured` / `rendezvous-hashing-assigned` / `rendezvous-hashing-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts rendezvous-hashing list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `RendezvousHashingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface RendezvousHashingSpec {
  name?: string;
  op: "configure" | "assign" | "status";
  nodes?: string[];
  keys?: string[];
  without?: string;
}
export interface RendezvousHashingResult {
  name: string;
  op: "configure" | "assign" | "status";
  status: "configured" | "assigned" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function rendezvousHashing(
  spec: RendezvousHashingSpec,
): RendezvousHashingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `rendezvousHashing spec ${JSON.stringify(spec)} is invalid — write rendezvousHashing({ op: "configure", nodes: ["east", "west", "north"], keys: ["alpha", "beta"] })`,
    );
  }
  return trapAndRefreshBoundLocals("rendezvousHashing", withTrapSite(toJsonValue(spec, "rendezvousHashing arg"), captureTrapSite())) as RendezvousHashingResult;
}

// ------------------------------------------------------- reed-solomon
/**
 * ReedSolomon trap (PM sequence 2026-12-24b
 * slice 1): durable named configure/recover/status, exact erasure recovery over GF(256) (data+parity shards journaled, any k of n shards recover payload exactly, too-few/corrupt/duplicate shard refused named) so an agent survives shard loss without full replication, reconfigure / recover-before-configure refused named,
 * host-owned and journaled. `reedSolomon({name?, op, data?, parity?, shards?})` with op
 * "configure" | "recover" | "status". Configure encodes data bytes [72,101,108,108,111] with 2 parity shards over GF(256) (poly 0x11d, Vandermonde rows x=1,2) giving shards 0:72|1:101|2:108|3:108|4:111|5:66|6:214; recover from any k=5 shards (0,2,4,5,6) reconstructs 72|101|108|108|111 exactly via Gaussian elimination (too-few/corrupt/duplicate/out-of-range shards refused; recover before configure refused). Status reports the shards or empty. Config carries data=/shards= entries, recover history carries recover=indices:bytes entries.
 * Journaled
 * (`reed-solomon-configured` / `reed-solomon-recovered` / `reed-solomon-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts reed-solomon list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ReedSolomonRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ReedSolomonSpec {
  name?: string;
  op: "configure" | "recover" | "status";
  data?: number[];
  parity?: number;
  shards?: string[];
}
export interface ReedSolomonResult {
  name: string;
  op: "configure" | "recover" | "status";
  status: "configured" | "recovered" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function reedSolomon(
  spec: ReedSolomonSpec,
): ReedSolomonResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `reedSolomon spec ${JSON.stringify(spec)} is invalid — write reedSolomon({ op: "configure", data: [72, 101, 108], parity: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("reedSolomon", withTrapSite(toJsonValue(spec, "reedSolomon arg"), captureTrapSite())) as ReedSolomonResult;
}

// ------------------------------------------------------- arithmetic-coding
/**
 * ArithmeticCoding trap (PM sequence 2026-12-24b
 * slice 2): durable named configure/decode/status, exact arithmetic coding of configured text under configured symbol probabilities (interval/code journaled, decode reconstructs exactly, bad probabilities/empty text refused named) so an agent compresses journal payloads near entropy, reconfigure / decode-before-configure refused named,
 * host-owned and journaled. `arithmeticCoding({name?, op, text?, probs?, code?, chars?})` with op
 * "configure" | "decode" | "status". Configure encodes banana under weights a=3|b=1|n=2 (total 6, symbols sorted) to the exact rational interval lo=61/108 hi=245/432 with midpoint code=163/288 (BigInt fractions, reduced); decode of 163/288 for 6 chars reconstructs banana exactly (bad probabilities/missing symbol/empty text/bad code refused; decode before configure refused). Status reports the interval or empty. Config carries text=/probs=/interval= entries, decode history carries decode=code:text entries.
 * Journaled
 * (`arithmetic-coding-configured` / `arithmetic-coding-decoded` / `arithmetic-coding-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts arithmetic-coding list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ArithmeticCodingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ArithmeticCodingSpec {
  name?: string;
  op: "configure" | "decode" | "status";
  text?: string;
  probs?: string[];
  code?: string;
  chars?: number;
}
export interface ArithmeticCodingResult {
  name: string;
  op: "configure" | "decode" | "status";
  status: "configured" | "decoded" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function arithmeticCoding(
  spec: ArithmeticCodingSpec,
): ArithmeticCodingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `arithmeticCoding spec ${JSON.stringify(spec)} is invalid — write arithmeticCoding({ op: "configure", text: "banana", probs: ["a=3", "b=1", "n=2"] })`,
    );
  }
  return trapAndRefreshBoundLocals("arithmeticCoding", withTrapSite(toJsonValue(spec, "arithmeticCoding arg"), captureTrapSite())) as ArithmeticCodingResult;
}

// ------------------------------------------------------- b-tree
/**
 * BTree trap (PM sequence 2026-12-24b
 * slice 3): durable named configure/query/status, exact B-tree (min degree pinned) insert/search/range over configured keys (tree shape journaled, range results exact sorted, duplicate/missing/bad degree refused named) so an agent indexes durable records with bounded fanout, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `bTree({name?, op, degree?, keys?, probe?, lo?, hi?})` with op
 * "configure" | "query" | "status". Configure inserts [10,20,5,6,12,30,7,17] into a min-degree-2 B-tree (CLRS proactive split of full nodes on descent) giving shape 10,20/5,6,7;12,17;30; query probe=12 lo=5 hi=17 finds the probe and returns the exact sorted range 5,6,7,10,12,17 (duplicate/missing key, bad degree, bad range refused; query before configure refused). Status reports the shape or empty. Config carries degree=/keys=/shape= entries, query history carries query=probe:lo-hi:count entries.
 * Journaled
 * (`b-tree-configured` / `b-tree-queried` / `b-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts b-tree list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `BTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BTreeSpec {
  name?: string;
  op: "configure" | "query" | "status";
  degree?: number;
  keys?: number[];
  probe?: number;
  lo?: number;
  hi?: number;
}
export interface BTreeResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function bTree(
  spec: BTreeSpec,
): BTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `bTree spec ${JSON.stringify(spec)} is invalid — write bTree({ op: "configure", degree: 2, keys: [10, 20, 5] })`,
    );
  }
  return trapAndRefreshBoundLocals("bTree", withTrapSite(toJsonValue(spec, "bTree arg"), captureTrapSite())) as BTreeResult;
}

// ------------------------------------------------------- red-black-tree
/**
 * RedBlackTree trap (PM sequence 2026-12-24b
 * slice 4): durable named configure/query/status, exact red-black insert with rotations/recoloring (root/colors/black-height journaled, inorder exact, duplicate/missing refused named) so an agent keeps ordered state balanced under churn, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `redBlackTree({name?, op, keys?, probe?, lo?, hi?})` with op
 * "configure" | "query" | "status". Configure inserts [41,38,31,12,19,8] with CLRS red-black insert (rotations/recoloring, NIL leaves black) giving root=38, inorder 8|12|19|31|38|41, colors 8:R|12:B|19:R|31:B|38:B|41:B, blackHeight=3; query probe=19 lo=12 hi=38 returns the exact sorted range 12,19,31,38 (duplicate/missing key, bad range refused; query before configure refused). Status reports the colors or empty. Config carries keys=/inorder=/colors=/root=/blackHeight= entries, query history carries query=probe:lo-hi:count entries.
 * Journaled
 * (`red-black-tree-configured` / `red-black-tree-queried` / `red-black-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts red-black-tree list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `RedBlackTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface RedBlackTreeSpec {
  name?: string;
  op: "configure" | "query" | "status";
  keys?: number[];
  probe?: number;
  lo?: number;
  hi?: number;
}
export interface RedBlackTreeResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function redBlackTree(
  spec: RedBlackTreeSpec,
): RedBlackTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `redBlackTree spec ${JSON.stringify(spec)} is invalid — write redBlackTree({ op: "configure", keys: [41, 38, 31] })`,
    );
  }
  return trapAndRefreshBoundLocals("redBlackTree", withTrapSite(toJsonValue(spec, "redBlackTree arg"), captureTrapSite())) as RedBlackTreeResult;
}

// ------------------------------------------------------- pairing-heap
/**
 * PairingHeap trap (PM sequence 2026-12-24b
 * slice 5): durable named configure/extract/status, exact pairing-heap meld/insert/extract-min sequence (extraction order journaled, decrease-key exact, extract-empty/duplicate refused named) so an agent schedules by priority with cheap melds, reconfigure / extract-before-configure refused named,
 * host-owned and journaled. `pairingHeap({name?, op, entries?, decreases?, takes?})` with op
 * "configure" | "extract" | "status". Configure meld-inserts entries a:5|b:3|c:8|d:1|e:3 into a pairing heap (compare priority then insertion order), applies decrease-key e:0 (cut + meld with root), and journals the exact extract-min order e|d|b|a|c (two-pass pairing of root children); extract takes=2 returns e,d leaving 3 (duplicate entry, unknown/not-lower decrease, extract-empty refused; extract before configure refused). Status reports the remaining order or empty. Config carries entries=/decreases=/order= entries, extract history carries extract=takes:names entries.
 * Journaled
 * (`pairing-heap-configured` / `pairing-heap-extracted` / `pairing-heap-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts pairing-heap list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `PairingHeapRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface PairingHeapSpec {
  name?: string;
  op: "configure" | "extract" | "status";
  entries?: string[];
  decreases?: string[];
  takes?: number;
}
export interface PairingHeapResult {
  name: string;
  op: "configure" | "extract" | "status";
  status: "configured" | "extracted" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function pairingHeap(
  spec: PairingHeapSpec,
): PairingHeapResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `pairingHeap spec ${JSON.stringify(spec)} is invalid — write pairingHeap({ op: "configure", entries: ["a:5", "b:3"] })`,
    );
  }
  return trapAndRefreshBoundLocals("pairingHeap", withTrapSite(toJsonValue(spec, "pairingHeap arg"), captureTrapSite())) as PairingHeapResult;
}

// ------------------------------------------------------- suffix-automaton
/**
 * SuffixAutomaton trap (PM sequence 2026-12-24b
 * slice 6): durable named configure/query/status, exact SAM built from configured text (state/transition counts journaled, substring + occurrence queries exact, empty text/pattern refused named) so an agent answers substring questions over logs in linear time, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `suffixAutomaton({name?, op, text?, pattern?})` with op
 * "configure" | "query" | "status". Configure builds the suffix automaton of banana: states=10, transitions=11 (0-a>5|0-b>1|0-n>7|1-a>2|2-n>3|3-a>4|4-n>6|5-n>7|6-a>8|7-a>9|9-n>6), substrings=15 distinct; query pattern=ana walks transitions and reports occ=2 endpos occurrences exact (empty text/pattern refused; query before configure refused). Status reports the transitions or empty. Config carries text=/states=/transitions=/substrings= entries, query history carries query=pattern:occ entries.
 * Journaled
 * (`suffix-automaton-configured` / `suffix-automaton-queried` / `suffix-automaton-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts suffix-automaton list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `SuffixAutomatonRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SuffixAutomatonSpec {
  name?: string;
  op: "configure" | "query" | "status";
  text?: string;
  pattern?: string;
}
export interface SuffixAutomatonResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function suffixAutomaton(
  spec: SuffixAutomatonSpec,
): SuffixAutomatonResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `suffixAutomaton spec ${JSON.stringify(spec)} is invalid — write suffixAutomaton({ op: "configure", text: "banana" })`,
    );
  }
  return trapAndRefreshBoundLocals("suffixAutomaton", withTrapSite(toJsonValue(spec, "suffixAutomaton arg"), captureTrapSite())) as SuffixAutomatonResult;
}

// ------------------------------------------------------- wavelet-tree
/**
 * WaveletTree trap (PM sequence 2026-12-24b
 * slice 7): durable named configure/query/status, exact wavelet tree over configured sequence (levels journaled, kth-in-range + count-in-range exact, bad range/k refused named) so an agent answers order statistics over event streams fast, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `waveletTree({name?, op, values?, lo?, hi?, k?, target?})` with op
 * "configure" | "query" | "status". Configure builds the wavelet tree of [5,2,8,2,9,1,5,3] over value range 1..9 (mid-split bitvectors, 0=left) journaling levels 00101000/100010;11/0001;11;01/110; query lo=1 hi=6 k=3 target=2 descends the tree for the exact kth smallest 2 and counts target occurrences 2 in range (bad range/k, empty values refused; query before configure refused). Status reports the levels or empty. Config carries values=/levels= entries, query history carries query=lo-hi:k:kth:count entries.
 * Journaled
 * (`wavelet-tree-configured` / `wavelet-tree-queried` / `wavelet-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts wavelet-tree list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `WaveletTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface WaveletTreeSpec {
  name?: string;
  op: "configure" | "query" | "status";
  values?: number[];
  lo?: number;
  hi?: number;
  k?: number;
  target?: number;
}
export interface WaveletTreeResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function waveletTree(
  spec: WaveletTreeSpec,
): WaveletTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `waveletTree spec ${JSON.stringify(spec)} is invalid — write waveletTree({ op: "configure", values: [5, 2, 8, 2] })`,
    );
  }
  return trapAndRefreshBoundLocals("waveletTree", withTrapSite(toJsonValue(spec, "waveletTree arg"), captureTrapSite())) as WaveletTreeResult;
}

// ------------------------------------------------------- fibonacci-heap
/**
 * FibonacciHeap trap (PM sequence 2026-12-24c
 * slice 1): durable named configure/extract/status, exact Fibonacci heap over configured entries (roots/root journaled, decrease-key + extract-min sequence exact, duplicate/bad decrease/extract-too-many refused named) so an agent reprioritizes queued work with cheap decrease-key, reconfigure / extract-before-configure refused named,
 * host-owned and journaled. `fibonacciHeap({name?, op, entries?, decreases?, takes?})` with op
 * "configure" | "extract" | "status". Configure inserts entries a:10 b:3 c:7 d:1 e:8 f:4 g:9 h:2 as lazy roots journaling root=d:1; extract decreases a to 0 (decrease-key cut) then extract-min with consolidation takes a:0, d:1, h:2 leaving root b:3 (duplicate entry, bad decrease, extract too many refused; extract before configure refused). Status reports the roots or empty. Config carries entries=/roots=/root= entries, extract history carries extract=label:pri|...:root=label:pri entries.
 * Journaled
 * (`fibonacci-heap-configured` / `fibonacci-heap-extracted` / `fibonacci-heap-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts fibonacci-heap list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `FibonacciHeapRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface FibonacciHeapSpec {
  name?: string;
  op: "configure" | "extract" | "status";
  entries?: string[];
  decreases?: string[];
  takes?: number;
}
export interface FibonacciHeapResult {
  name: string;
  op: "configure" | "extract" | "status";
  status: "configured" | "extracted" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function fibonacciHeap(
  spec: FibonacciHeapSpec,
): FibonacciHeapResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `fibonacciHeap spec ${JSON.stringify(spec)} is invalid — write fibonacciHeap({ op: "configure", entries: ["a:10", "b:3"] })`,
    );
  }
  return trapAndRefreshBoundLocals("fibonacciHeap", withTrapSite(toJsonValue(spec, "fibonacciHeap arg"), captureTrapSite())) as FibonacciHeapResult;
}

// ------------------------------------------------------- splay-tree
/**
 * SplayTree trap (PM sequence 2026-12-24c
 * slice 2): durable named configure/query/status, exact splay tree over configured keys (root/preorder/inorder journaled, access splays target to root exact, duplicate/missing refused named) so an agent keeps hot keys at the root of ordered state, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `splayTree({name?, op, keys?, target?})` with op
 * "configure" | "query" | "status". Configure splay-inserts keys [8,3,10,1,6,14,4,7,13] journaling root=13 preorder 13|7|4|3|1|6|10|8|14 inorder sorted; query target=6 splays it to the root in 3 rotations, preorder 6|4|3|1|13|7|10|8|14 (duplicate key, missing target refused; query before configure refused). Status reports the preorder or empty. Config carries keys=/root=/inorder=/preorder= entries, query history carries access=target:root=target:rotations=N:preorder=... entries.
 * Journaled
 * (`splay-tree-configured` / `splay-tree-queried` / `splay-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts splay-tree list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `SplayTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SplayTreeSpec {
  name?: string;
  op: "configure" | "query" | "status";
  keys?: number[];
  target?: number;
}
export interface SplayTreeResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function splayTree(
  spec: SplayTreeSpec,
): SplayTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `splayTree spec ${JSON.stringify(spec)} is invalid — write splayTree({ op: "configure", keys: [8, 3, 10] })`,
    );
  }
  return trapAndRefreshBoundLocals("splayTree", withTrapSite(toJsonValue(spec, "splayTree arg"), captureTrapSite())) as SplayTreeResult;
}

// ------------------------------------------------------- kd-tree
/**
 * KdTree trap (PM sequence 2026-12-24c
 * slice 3): durable named configure/query/status, exact kd-tree over configured points (root/preorder journaled, nearest-neighbor + visited count exact, duplicate/bad point refused named) so an agent finds the nearest site/tool/resource in space fast, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `kdTree({name?, op, points?, x?, y?})` with op
 * "configure" | "query" | "status". Configure builds the kd-tree of points a:2,3 b:5,4 c:9,6 d:4,7 e:8,1 f:7,2 g:1,5 (median split, alternating axes) journaling root=b@5,4 preorder b@5,4|g@1,5|a@2,3|d@4,7|f@7,2|e@8,1|c@9,6; query x=6 y=5 branch-and-bound finds nearest b@5,4 at dist2=2 visiting 6 nodes (duplicate label/point, bad point refused; query before configure refused). Status reports the preorder or empty. Config carries points=/root=/preorder= entries, query history carries query=x,y:label@x,y:dist2:visited=N entries.
 * Journaled
 * (`kd-tree-configured` / `kd-tree-queried` / `kd-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts kd-tree list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `KdTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface KdTreeSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: string[];
  x?: number;
  y?: number;
}
export interface KdTreeResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function kdTree(
  spec: KdTreeSpec,
): KdTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `kdTree spec ${JSON.stringify(spec)} is invalid — write kdTree({ op: "configure", points: ["a:2,3", "b:5,4"] })`,
    );
  }
  return trapAndRefreshBoundLocals("kdTree", withTrapSite(toJsonValue(spec, "kdTree arg"), captureTrapSite())) as KdTreeResult;
}

// ------------------------------------------------------- byte-pair-encoding
/**
 * BytePairEncoding trap (PM sequence 2026-12-24c
 * slice 4): durable named configure/encode/status, exact BPE merges learned from configured text (merges/vocab journaled, encode exact tokens, empty text/bad merges/unknown char refused named) so an agent budgets tokens with the real tokenizer merges, reconfigure / encode-before-configure refused named,
 * host-owned and journaled. `bytePairEncoding({name?, op, text?, merges?, word?})` with op
 * "configure" | "encode" | "status". Configure learns 3 BPE merges from aaabdaaabac (most-frequent pair, lexicographic tie-break) journaling merges a+a|a+b|aa+ab, vocab a|aa|aaab|ab|b|c|d, corpus tokens aaab|d|aaab|a|c; encode word=aaabac applies merges in order giving tokens aaab,a,c (empty text, bad merges, unknown char refused; encode before configure refused). Status reports the merges or empty. Config carries text=/merges=/vocab=/tokens= entries, encode history carries encode=word:token|... entries.
 * Journaled
 * (`byte-pair-encoding-configured` / `byte-pair-encoding-encoded` / `byte-pair-encoding-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts byte-pair-encoding list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `BytePairEncodingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BytePairEncodingSpec {
  name?: string;
  op: "configure" | "encode" | "status";
  text?: string;
  merges?: number;
  word?: string;
}
export interface BytePairEncodingResult {
  name: string;
  op: "configure" | "encode" | "status";
  status: "configured" | "encoded" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function bytePairEncoding(
  spec: BytePairEncodingSpec,
): BytePairEncodingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `bytePairEncoding spec ${JSON.stringify(spec)} is invalid — write bytePairEncoding({ op: "configure", text: "aaabdaaabac", merges: 3 })`,
    );
  }
  return trapAndRefreshBoundLocals("bytePairEncoding", withTrapSite(toJsonValue(spec, "bytePairEncoding arg"), captureTrapSite())) as BytePairEncodingResult;
}

// ------------------------------------------------------- fm-index
/**
 * FmIndex trap (PM sequence 2026-12-24c
 * slice 5): durable named configure/query/status, exact FM-index over configured text (BWT/suffix-array/C-table journaled, backward-search interval + occurrence positions exact, empty text/pattern refused named) so an agent counts and locates log patterns without scanning, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `fmIndex({name?, op, text?, pattern?})` with op
 * "configure" | "query" | "status". Configure builds the FM-index of banana (sentinel $) journaling bwt=annb$aa, suffix array 6|5|3|1|0|4|2, C-table $:0|a:1|b:4|n:5; query pattern=ana backward-searches to interval 2-4, occ=2 at positions 1|3 exact (empty text/pattern, pattern longer than text refused; query before configure refused). Status reports the BWT/suffix array or empty. Config carries text=/bwt=/sa=/c= entries, query history carries query=pattern:occ:lo-hi:pos|... entries.
 * Journaled
 * (`fm-index-configured` / `fm-index-queried` / `fm-index-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts fm-index list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `FmIndexRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface FmIndexSpec {
  name?: string;
  op: "configure" | "query" | "status";
  text?: string;
  pattern?: string;
}
export interface FmIndexResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function fmIndex(
  spec: FmIndexSpec,
): FmIndexResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `fmIndex spec ${JSON.stringify(spec)} is invalid — write fmIndex({ op: "configure", text: "banana" })`,
    );
  }
  return trapAndRefreshBoundLocals("fmIndex", withTrapSite(toJsonValue(spec, "fmIndex arg"), captureTrapSite())) as FmIndexResult;
}

// ------------------------------------------------------- geohash
/**
 * Geohash trap (PM sequence 2026-12-24c
 * slice 6): durable named configure/query/status, exact geohash cell for configured lat/lon/precision (hash/bounds/center journaled, neighbor cell exact, out-of-range lat/lon/precision/bad direction refused named) so an agent buckets locations into shared prefix cells, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `geohash({name?, op, lat?, lon?, precision?, direction?})` with op
 * "configure" | "query" | "status". Configure encodes lat=42.605 lon=-5.603 at precision 5 journaling hash=ezs42, bounds 42.583008|42.626953|-5.625|-5.581055, center 42.60498|-5.603027; query direction=north shifts by one cell height giving neighbor ezs48 center 42.648926|-5.603027 exact (out-of-range lat/lon/precision, bad direction refused; query before configure refused). Status reports the hash/center or empty. Config carries point=/hash=/bounds=/center= entries, query history carries query=direction:hash entries.
 * Journaled
 * (`geohash-configured` / `geohash-queried` / `geohash-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts geohash list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `GeohashRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface GeohashSpec {
  name?: string;
  op: "configure" | "query" | "status";
  lat?: number;
  lon?: number;
  precision?: number;
  direction?: string;
}
export interface GeohashResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function geohash(
  spec: GeohashSpec,
): GeohashResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `geohash spec ${JSON.stringify(spec)} is invalid — write geohash({ op: "configure", lat: 42.605, lon: -5.603, precision: 5 })`,
    );
  }
  return trapAndRefreshBoundLocals("geohash", withTrapSite(toJsonValue(spec, "geohash arg"), captureTrapSite())) as GeohashResult;
}

// ------------------------------------------------------- lamport-clock
/**
 * Lamport-clock trap (PM sequence 2026-12-24c
 * slice 7): durable named configure/query/status, exact Lamport clocks over configured nodes/events (per-node clocks + event history journaled, receive-without-send/unknown node refused named) so an agent orders distributed events causally without wall clocks, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `lamportClock({name?, op, nodes?, events?})` with op
 * "configure" | "query" | "status". Configure nodes a|b|c journaling clocks a:0|b:0|c:0; query events local:a, send:a>b:m1, local:b, receive:b:m1, send:b>c:m2, receive:c:m2, local:c, send:c>a:m3, receive:a:m3 tick local/send and max+1 on receive giving clocks a:8|b:4|c:7, messages m1:a>b:2|m2:b>c:4|m3:c>a:7 exact (receive-without-send, unknown node, duplicate message refused; query before configure refused). Status reports the clocks/messages or empty. Config carries nodes=/clocks=/messages= entries, query history carries query=event:clock entries.
 * Journaled
 * (`lamport-clock-configured` / `lamport-clock-queried` / `lamport-clock-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts lamport-clock list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `LamportClockRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface LamportClockSpec {
  name?: string;
  op: "configure" | "query" | "status";
  nodes?: string[];
  events?: string[];
}
export interface LamportClockResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function lamportClock(
  spec: LamportClockSpec,
): LamportClockResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `lamportClock spec ${JSON.stringify(spec)} is invalid — write lamportClock({ op: "configure", nodes: ["a", "b", "c"] })`,
    );
  }
  return trapAndRefreshBoundLocals("lamportClock", withTrapSite(toJsonValue(spec, "lamportClock arg"), captureTrapSite())) as LamportClockResult;
}


// ------------------------------------------------------- interval-tree
/**
 * Interval-tree trap (PM sequence 2026-12-24d slice 1):
 * durable named configure/query/status, exact interval tree over configured intervals (root/preorder max-end journaled, point query hits + visited exact, duplicate/bad interval/bad point refused named) so an agent finds overlapping reservations/windows without scanning every interval, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `intervalTree({name?, op, intervals?, point?})` with op
 * "configure" | "query" | "status". Configure intervals a:1:5,b:3:8,c:6:10,d:9:14,e:12:16,f:2:4 journaling order a|f|b|c|d|e, root c:16, preorder c:16|f:8|a:5|b:8|e:16|d:14 (name:subtree-max-end); query point 7 hits b:3:8|c:6:10 visiting c|f|b|e|d exact (duplicate interval, bad interval, bad point refused; query before configure refused). Status reports the root/preorder or empty. Config carries intervals=/order=/root=/preorder= entries, query history carries query=point:hit-names entries.
 * Journaled
 * (`interval-tree-configured` / `interval-tree-queried` / `interval-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts interval-tree list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `IntervalTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface IntervalTreeSpec {
  name?: string;
  op: "configure" | "query" | "status";
  intervals?: string[];
  point?: number;
}
export interface IntervalTreeResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function intervalTree(
  spec: IntervalTreeSpec,
): IntervalTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `intervalTree spec ${JSON.stringify(spec)} is invalid — write intervalTree({ op: "configure", intervals: ["a:1:5", "b:3:8"] })`,
    );
  }
  return trapAndRefreshBoundLocals("intervalTree", withTrapSite(toJsonValue(spec, "intervalTree arg"), captureTrapSite())) as IntervalTreeResult;
}


// ------------------------------------------------------- radix-tree
/**
 * Radix-tree trap (PM sequence 2026-12-24d slice 2):
 * durable named configure/query/status, exact compressed radix tree over configured keys (edges journaled, prefix matches exact, duplicate/bad key/unknown prefix refused named) so an agent routes by key prefix with compressed edges, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `radixTree({name?, op, keys?, prefix?})` with op
 * "configure" | "query" | "status". Configure keys apple,app,application,apply,banana,band,can,cane journaling sorted keys and compressed edges app*|appl|apple*|application*|apply*|ban|banana*|band*|can*|cane* (* = terminal); query prefix appl matches apple|application|apply exact (duplicate key, bad key, unknown prefix refused; query before configure refused). Status reports the edges or empty. Config carries keys=/edges= entries, query history carries query=prefix:count entries.
 * Journaled
 * (`radix-tree-configured` / `radix-tree-queried` / `radix-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts radix-tree list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `RadixTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface RadixTreeSpec {
  name?: string;
  op: "configure" | "query" | "status";
  keys?: string[];
  prefix?: string;
}
export interface RadixTreeResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function radixTree(
  spec: RadixTreeSpec,
): RadixTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `radixTree spec ${JSON.stringify(spec)} is invalid — write radixTree({ op: "configure", keys: ["apple", "app", "banana"] })`,
    );
  }
  return trapAndRefreshBoundLocals("radixTree", withTrapSite(toJsonValue(spec, "radixTree arg"), captureTrapSite())) as RadixTreeResult;
}


// ------------------------------------------------------- cartesian-tree
/**
 * Cartesian-tree trap (PM sequence 2026-12-24d slice 3):
 * durable named configure/query/status, exact min-heap cartesian tree over configured values (root/preorder/inorder journaled, target path/depth exact, duplicate/bad values/unknown target refused named) so an agent gets RMQ structure from a series in one pass, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `cartesianTree({name?, op, values?, target?})` with op
 * "configure" | "query" | "status". Configure values 5|2|8|1|9|3|7 journaling root 1, preorder 1|2|5|8|3|9|7, inorder 5|2|8|1|9|3|7 (min-heap by value, inorder = the series); query target 9 gives path 1|3|9 at depth 2 exact (duplicate values, bad values, unknown target refused; query before configure refused). Status reports the preorder/inorder or empty. Config carries values=/root=/preorder=/inorder= entries, query history carries query=target:depth entries.
 * Journaled
 * (`cartesian-tree-configured` / `cartesian-tree-queried` / `cartesian-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts cartesian-tree list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `CartesianTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface CartesianTreeSpec {
  name?: string;
  op: "configure" | "query" | "status";
  values?: number[];
  target?: number;
}
export interface CartesianTreeResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function cartesianTree(
  spec: CartesianTreeSpec,
): CartesianTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `cartesianTree spec ${JSON.stringify(spec)} is invalid — write cartesianTree({ op: "configure", values: [5, 2, 8, 1] })`,
    );
  }
  return trapAndRefreshBoundLocals("cartesianTree", withTrapSite(toJsonValue(spec, "cartesianTree arg"), captureTrapSite())) as CartesianTreeResult;
}


// ------------------------------------------------------- binomial-heap
/**
 * Binomial-heap trap (PM sequence 2026-12-24d slice 4):
 * durable named configure/query/status, exact binomial heap over configured entries (sorted/roots/orders journaled, extract-min sequence + remaining forest exact, duplicate/bad entry/takes-too-many refused named) so an agent merges priority queues by linking equal-order trees, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `binomialHeap({name?, op, entries?, takes?})` with op
 * "configure" | "query" | "status". Configure entries a:5,b:2,c:8,d:1,e:9,f:3,g:7,h:4 journaling sorted d:1|b:2|f:3|h:4|a:5|g:7|c:8|e:9, root d:1, forest orders 3; query takes 3 extracts d:1|b:2|f:3 leaving h:4|a:5|g:7|c:8|e:9 with orders 0|2 and root h:4 exact (duplicate entry, bad entry, takes-too-many refused; query before configure refused). Status reports the sorted/orders or empty. Config carries entries=/sorted=/roots=/orders= entries, query history carries query=takesN:extracted-names entries.
 * Journaled
 * (`binomial-heap-configured` / `binomial-heap-queried` / `binomial-heap-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts binomial-heap list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `BinomialHeapRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BinomialHeapSpec {
  name?: string;
  op: "configure" | "query" | "status";
  entries?: string[];
  takes?: number;
}
export interface BinomialHeapResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function binomialHeap(
  spec: BinomialHeapSpec,
): BinomialHeapResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `binomialHeap spec ${JSON.stringify(spec)} is invalid — write binomialHeap({ op: "configure", entries: ["a:5", "b:2"] })`,
    );
  }
  return trapAndRefreshBoundLocals("binomialHeap", withTrapSite(toJsonValue(spec, "binomialHeap arg"), captureTrapSite())) as BinomialHeapResult;
}


// ------------------------------------------------------- quotient-filter
/**
 * Quotient-filter trap (PM sequence 2026-12-24d slice 5):
 * durable named configure/query/status, exact quotient filter over configured items (quotient:remainder slots journaled, probe present/absent exact, duplicate/bad item/probe refused named) so an agent tests set membership in bounded slots before expensive lookups, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `quotientFilter({name?, op, items?, probe?})` with op
 * "configure" | "query" | "status". Configure items alpha,beta,gamma,delta,epsilon,zeta in 16 slots journaling quotient:remainder slots 0:10|1:13|2:1|10:11|11:15|12:7 (FNV-1a fingerprint mod 256, quotient = high nibble, remainder = low nibble); query probe beta is present at slot 12:7 exact (duplicate item, bad item, bad probe refused; query before configure refused). Status reports the slots or empty. Config carries items=/slots=/capacity= entries, query history carries query=probe:result:quotient:remainder entries.
 * Journaled
 * (`quotient-filter-configured` / `quotient-filter-queried` / `quotient-filter-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts quotient-filter list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `QuotientFilterRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface QuotientFilterSpec {
  name?: string;
  op: "configure" | "query" | "status";
  items?: string[];
  probe?: string;
}
export interface QuotientFilterResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function quotientFilter(
  spec: QuotientFilterSpec,
): QuotientFilterResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `quotientFilter spec ${JSON.stringify(spec)} is invalid — write quotientFilter({ op: "configure", items: ["alpha", "beta"] })`,
    );
  }
  return trapAndRefreshBoundLocals("quotientFilter", withTrapSite(toJsonValue(spec, "quotientFilter arg"), captureTrapSite())) as QuotientFilterResult;
}


// ------------------------------------------------------- rope
/**
 * Rope trap (PM sequence 2026-12-24d slice 6):
 * durable named configure/query/status, exact balanced rope over configured chunks (lengths/root weight journaled, range substring + leaves touched exact, bad chunk/bad range refused named) so an agent edits long documents by chunk without copying the whole text, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `rope({name?, op, chunks?, start?, end?})` with op
 * "configure" | "query" | "status". Configure chunks the /quick /brown /fox /jumps (trailing spaces kept) journaling lengths 4|6|6|4|5, total length 25, root weight 10 (balanced rope, weight = left-subtree length); query range 4:15 gives substring quick brown touching 2 leaves exact (bad chunk, bad range, range out of bounds refused; query before configure refused). Status reports the lengths/weight or empty. Config carries chunks=/lengths=/length=/weight= entries, query history carries query=start:end:substring entries.
 * Journaled
 * (`rope-configured` / `rope-queried` / `rope-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts rope list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `RopeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface RopeSpec {
  name?: string;
  op: "configure" | "query" | "status";
  chunks?: string[];
  start?: number;
  end?: number;
}
export interface RopeResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function rope(
  spec: RopeSpec,
): RopeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `rope spec ${JSON.stringify(spec)} is invalid — write rope({ op: "configure", chunks: ["the ", "quick "] })`,
    );
  }
  return trapAndRefreshBoundLocals("rope", withTrapSite(toJsonValue(spec, "rope arg"), captureTrapSite())) as RopeResult;
}


// ------------------------------------------------------- delta-encoding
/**
 * Delta-encoding trap (PM sequence 2026-12-24d slice 7):
 * durable named configure/query/status, exact delta + zigzag-varint encoding of configured values (deltas/bytes journaled, prefix reconstruction exact, bad values/bad index refused named) so an agent stores metric series compactly and rebuilds any prefix, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `deltaEncoding({name?, op, values?, index?})` with op
 * "configure" | "query" | "status". Configure values 100|102|105|103|110|108|115 journaling deltas 100|2|3|-2|7|-2|7 and zigzag-varint bytes c801|04|06|03|0e|03|0e (8 bytes total); query index 4 reconstructs 110 from the delta prefix exact (bad values, bad index refused; query before configure refused). Status reports the deltas/bytes or empty. Config carries values=/deltas=/bytes= entries, query history carries query=index:reconstructed entries.
 * Journaled
 * (`delta-encoding-configured` / `delta-encoding-queried` / `delta-encoding-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts delta-encoding list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `DeltaEncodingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface DeltaEncodingSpec {
  name?: string;
  op: "configure" | "query" | "status";
  values?: number[];
  index?: number;
}
export interface DeltaEncodingResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function deltaEncoding(
  spec: DeltaEncodingSpec,
): DeltaEncodingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `deltaEncoding spec ${JSON.stringify(spec)} is invalid — write deltaEncoding({ op: "configure", values: [100, 102, 105] })`,
    );
  }
  return trapAndRefreshBoundLocals("deltaEncoding", withTrapSite(toJsonValue(spec, "deltaEncoding arg"), captureTrapSite())) as DeltaEncodingResult;
}


// ------------------------------------------------------- run-length-encoding
/**
 * Run-length-encoding trap (PM sequence 2026-12-24e slice 1):
 * durable named configure/query/status, exact run-length encoding of configured text (runs/encoded journaled, run span exact, bad text/bad index refused named) so an agent compresses repetitive logs and locates any run, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `runLengthEncoding({name?, op, text?, index?})` with op
 * "configure" | "query" | "status". Configure text aaabbbbcddddd journaling runs a3|b4|c1|d5 and encoded a3b4c1d5 (8 chars); query index 1 returns run b:4 spanning 3-7 exact (bad text, bad index refused; query before configure refused). Status reports the runs/encoded or empty. Config carries text=/runs=/encoded= entries, query history carries query=index:char:count entries.
 * Journaled
 * (`run-length-encoding-configured` / `run-length-encoding-queried` / `run-length-encoding-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts run-length-encoding list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `RunLengthEncodingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface RunLengthEncodingSpec {
  name?: string;
  op: "configure" | "query" | "status";
  text?: string;
  index?: number;
}
export interface RunLengthEncodingResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function runLengthEncoding(
  spec: RunLengthEncodingSpec,
): RunLengthEncodingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `runLengthEncoding spec ${JSON.stringify(spec)} is invalid — write runLengthEncoding({ op: "configure", text: "aaabbb" })`,
    );
  }
  return trapAndRefreshBoundLocals("runLengthEncoding", withTrapSite(toJsonValue(spec, "runLengthEncoding arg"), captureTrapSite())) as RunLengthEncodingResult;
}


// ------------------------------------------------------- lzw-compression
/**
 * Lzw-compression trap (PM sequence 2026-12-24e slice 2):
 * durable named configure/query/status, exact LZW compression of configured text (codes/dictionary journaled, code entry exact, bad text/bad index refused named) so an agent compresses repeated substrings into dictionary codes, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `lzwCompression({name?, op, text?, index?})` with op
 * "configure" | "query" | "status". Configure text ababcbabab journaling codes 0|1|3|2|4|7 and dictionary a|b|c|ab|ba|abc|cb|bab; query index 4 returns code 4 entry ba exact (bad text, bad index refused; query before configure refused). Status reports the codes/dictionary or empty. Config carries text=/codes=/dict= entries, query history carries query=index:code:entry entries.
 * Journaled
 * (`lzw-compression-configured` / `lzw-compression-queried` / `lzw-compression-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts lzw-compression list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `LzwCompressionRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface LzwCompressionSpec {
  name?: string;
  op: "configure" | "query" | "status";
  text?: string;
  index?: number;
}
export interface LzwCompressionResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function lzwCompression(
  spec: LzwCompressionSpec,
): LzwCompressionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `lzwCompression spec ${JSON.stringify(spec)} is invalid — write lzwCompression({ op: "configure", text: "abab" })`,
    );
  }
  return trapAndRefreshBoundLocals("lzwCompression", withTrapSite(toJsonValue(spec, "lzwCompression arg"), captureTrapSite())) as LzwCompressionResult;
}


// ------------------------------------------------------- b-plus-tree
/**
 * B-plus-tree trap (PM sequence 2026-12-24e slice 3):
 * durable named configure/query/status, exact B+ tree leaves over configured keys (leaves/separators journaled, probe leaf/position exact, duplicate/bad keys/bad probe refused named) so an agent routes key lookups through separators to one leaf, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `bPlusTree({name?, op, keys?, probe?})` with op
 * "configure" | "query" | "status". Configure keys 10|20|30|40|50|60|70|80 journaling leaves 10-20-30|40-50-60|70-80 and separators 40|70 (leaf capacity 3); query probe 50 routes to leaf 1 position 1 exact (duplicate/bad keys, bad probe refused; query before configure refused). Status reports the leaves/separators or empty. Config carries keys=/leaves=/separators= entries, query history carries query=probe:leaf:position entries.
 * Journaled
 * (`b-plus-tree-configured` / `b-plus-tree-queried` / `b-plus-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts b-plus-tree list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `BPlusTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BPlusTreeSpec {
  name?: string;
  op: "configure" | "query" | "status";
  keys?: number[];
  probe?: number;
}
export interface BPlusTreeResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function bPlusTree(
  spec: BPlusTreeSpec,
): BPlusTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `bPlusTree spec ${JSON.stringify(spec)} is invalid — write bPlusTree({ op: "configure", keys: [10, 20, 30] })`,
    );
  }
  return trapAndRefreshBoundLocals("bPlusTree", withTrapSite(toJsonValue(spec, "bPlusTree arg"), captureTrapSite())) as BPlusTreeResult;
}


// ------------------------------------------------------- ternary-search-tree
/**
 * Ternary-search-tree trap (PM sequence 2026-12-24e slice 4):
 * durable named configure/query/status, exact ternary search tree over configured words (nodes journaled, word path/steps exact, duplicate/bad word refused named) so an agent searches a word set with shared prefixes in few comparisons, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `ternarySearchTree({name?, op, words?, word?})` with op
 * "configure" | "query" | "status". Configure words cat|car|card|dog|do journaling nodes c|a|t*|r*|d*|d|o*|g* (8 nodes, * = word end, insertion order); query word card walks path c>a>t>r>d in 5 steps found exact (duplicate/bad words, bad word refused; query before configure refused). Status reports the nodes/words or empty. Config carries words=/nodes= entries, query history carries query=word:found:steps entries.
 * Journaled
 * (`ternary-search-tree-configured` / `ternary-search-tree-queried` / `ternary-search-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts ternary-search-tree list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `TernarySearchTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface TernarySearchTreeSpec {
  name?: string;
  op: "configure" | "query" | "status";
  words?: string[];
  word?: string;
}
export interface TernarySearchTreeResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function ternarySearchTree(
  spec: TernarySearchTreeSpec,
): TernarySearchTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `ternarySearchTree spec ${JSON.stringify(spec)} is invalid — write ternarySearchTree({ op: "configure", words: ["cat", "car"] })`,
    );
  }
  return trapAndRefreshBoundLocals("ternarySearchTree", withTrapSite(toJsonValue(spec, "ternarySearchTree arg"), captureTrapSite())) as TernarySearchTreeResult;
}


// ------------------------------------------------------- robin-hood-hashing
/**
 * Robin-hood-hashing trap (PM sequence 2026-12-24e slice 5):
 * durable named configure/query/status, exact robin-hood hash table over configured keys (slots/distances journaled, probe slot/probes exact, duplicate/bad keys/bad capacity/bad probe refused named) so an agent keeps hash lookups short by stealing from the rich, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `robinHoodHashing({name?, op, keys?, capacity?, probe?})` with op
 * "configure" | "query" | "status". Configure keys 10|21|32|15|26|37|5 capacity 11 journaling table 21:1|32:2|-|-|15:0|26:1|37:2|5:2|-|-|10:0 (key:distance, hash key mod capacity) maxDistance 2; query probe 26 found slot 5 in 2 probes exact (duplicate/bad keys, bad capacity, bad probe refused; query before configure refused). Status reports the table/maxDistance or empty. Config carries keys=/capacity=/table= entries, query history carries query=probe:slot:probes entries.
 * Journaled
 * (`robin-hood-hashing-configured` / `robin-hood-hashing-queried` / `robin-hood-hashing-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts robin-hood-hashing list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `RobinHoodHashingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface RobinHoodHashingSpec {
  name?: string;
  op: "configure" | "query" | "status";
  keys?: number[];
  capacity?: number;
  probe?: number;
}
export interface RobinHoodHashingResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function robinHoodHashing(
  spec: RobinHoodHashingSpec,
): RobinHoodHashingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `robinHoodHashing spec ${JSON.stringify(spec)} is invalid — write robinHoodHashing({ op: "configure", keys: [10, 21], capacity: 11 })`,
    );
  }
  return trapAndRefreshBoundLocals("robinHoodHashing", withTrapSite(toJsonValue(spec, "robinHoodHashing arg"), captureTrapSite())) as RobinHoodHashingResult;
}


// ------------------------------------------------------- linear-probing
/**
 * Linear-probing trap (PM sequence 2026-12-24e slice 6):
 * durable named configure/query/status, exact linear-probing hash table over configured keys (table/insert probes journaled, probe slot/probes exact, duplicate/bad keys/bad capacity/bad probe refused named) so an agent measures clustering before choosing a table size, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `linearProbing({name?, op, keys?, capacity?, probe?})` with op
 * "configure" | "query" | "status". Configure keys 12|22|32|42|15|25 capacity 10 journaling table -|-|12|22|32|42|15|25|-|- insert probes 1|2|3|4|2|3 maxCluster 6 (hash key mod capacity); query probe 25 found slot 7 in 3 probes exact (duplicate/bad keys, bad capacity, bad probe refused; query before configure refused). Status reports the table/maxCluster or empty. Config carries keys=/capacity=/table=/insertProbes= entries, query history carries query=probe:slot:probes entries.
 * Journaled
 * (`linear-probing-configured` / `linear-probing-queried` / `linear-probing-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts linear-probing list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `LinearProbingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface LinearProbingSpec {
  name?: string;
  op: "configure" | "query" | "status";
  keys?: number[];
  capacity?: number;
  probe?: number;
}
export interface LinearProbingResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function linearProbing(
  spec: LinearProbingSpec,
): LinearProbingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `linearProbing spec ${JSON.stringify(spec)} is invalid — write linearProbing({ op: "configure", keys: [12, 22], capacity: 10 })`,
    );
  }
  return trapAndRefreshBoundLocals("linearProbing", withTrapSite(toJsonValue(spec, "linearProbing arg"), captureTrapSite())) as LinearProbingResult;
}


// ------------------------------------------------------- persistent-array
/**
 * Persistent-array trap (PM sequence 2026-12-24e slice 7):
 * durable named configure/query/status, exact persistent array versions over configured values+updates (snapshots/copies journaled, version/index value exact, bad values/bad updates/bad version/bad index refused named) so an agent reads any historical version without copying the whole array, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `persistentArray({name?, op, values?, updates?, version?, index?})` with op
 * "configure" | "query" | "status". Configure values 5|9|2|7|11|3|8|6 updates 2:20|5:30|2:21 journaling 4 version snapshots and copies 12 (4 path nodes copied per update at depth 3); query version 2 index 5 returns 30 exact (bad values, bad updates, bad version, bad index refused; query before configure refused). Status reports the versions/copies or empty. Config carries values=/updates=/versions= entries, query history carries query=version:index:value entries.
 * Journaled
 * (`persistent-array-configured` / `persistent-array-queried` / `persistent-array-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts persistent-array list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `PersistentArrayRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface PersistentArraySpec {
  name?: string;
  op: "configure" | "query" | "status";
  values?: number[];
  updates?: string[];
  version?: number;
  index?: number;
}
export interface PersistentArrayResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function persistentArray(
  spec: PersistentArraySpec,
): PersistentArrayResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `persistentArray spec ${JSON.stringify(spec)} is invalid — write persistentArray({ op: "configure", values: [5, 9], updates: ["0:7"] })`,
    );
  }
  return trapAndRefreshBoundLocals("persistentArray", withTrapSite(toJsonValue(spec, "persistentArray arg"), captureTrapSite())) as PersistentArrayResult;
}


// ------------------------------------------------------- counting-bloom-filter
/**
 * Counting-bloom-filter trap (PM sequence 2026-12-24f slice 1):
 * durable named configure/query/status, exact counting bloom filter over configured items (counters journaled, item count estimate exact, bad items/bad size/bad hashes/bad item refused named) so an agent tracks how often tools/files recur before spending a lookup, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `countingBloomFilter({name?, op, items?, size?, hashes?, item?})` with op
 * "configure" | "query" | "status". Configure items alpha|beta|alpha|gamma|beta|alpha size 16 hashes 3 journaling counters 0|0|0|0|1|2|2|3|0|0|1|3|3|3|0|0 (sum 18, nonzero 8); query item alpha returns estimate 3 exact at positions 11|12|13 (bad items, bad size, bad hashes, bad item refused; query before configure refused). Status reports the counters/sum or empty. Config carries items=/size=/hashes=/counters= entries, query history carries query=item:estimate entries.
 * Journaled
 * (`counting-bloom-filter-configured` / `counting-bloom-filter-queried` / `counting-bloom-filter-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts counting-bloom-filter list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `CountingBloomFilterRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface CountingBloomFilterSpec {
  name?: string;
  op: "configure" | "query" | "status";
  items?: string[];
  size?: number;
  hashes?: number;
  item?: string;
}
export interface CountingBloomFilterResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function countingBloomFilter(
  spec: CountingBloomFilterSpec,
): CountingBloomFilterResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `countingBloomFilter spec ${JSON.stringify(spec)} is invalid — write countingBloomFilter({ op: "configure", items: ["alpha"], size: 16, hashes: 3 })`,
    );
  }
  return trapAndRefreshBoundLocals("countingBloomFilter", withTrapSite(toJsonValue(spec, "countingBloomFilter arg"), captureTrapSite())) as CountingBloomFilterResult;
}


// ------------------------------------------------------- hilbert-curve
/**
 * Hilbert-curve trap (PM sequence 2026-12-24f slice 2):
 * durable named configure/query/status, exact Hilbert curve over configured order (cells/path journaled, point distance exact, bad order/bad x/bad y refused named) so an agent buckets 2D sites into locality-preserving 1D keys, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `hilbertCurve({name?, op, order?, x?, y?})` with op
 * "configure" | "query" | "status". Configure order 3 journaling 64 cells and the full traversal path starting 0,0>0,1>1,1>1,0; query point 5,3 returns distance 52 exact (bad order, bad x, bad y refused; query before configure refused). Status reports the cells/path or empty. Config carries order=/cells=/path= entries, query history carries query=x,y:distance entries.
 * Journaled
 * (`hilbert-curve-configured` / `hilbert-curve-queried` / `hilbert-curve-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts hilbert-curve list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `HilbertCurveRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface HilbertCurveSpec {
  name?: string;
  op: "configure" | "query" | "status";
  order?: number;
  x?: number;
  y?: number;
}
export interface HilbertCurveResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function hilbertCurve(
  spec: HilbertCurveSpec,
): HilbertCurveResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `hilbertCurve spec ${JSON.stringify(spec)} is invalid — write hilbertCurve({ op: "configure", order: 3 })`,
    );
  }
  return trapAndRefreshBoundLocals("hilbertCurve", withTrapSite(toJsonValue(spec, "hilbertCurve arg"), captureTrapSite())) as HilbertCurveResult;
}


// ------------------------------------------------------- quad-tree
/**
 * Quad-tree trap (PM sequence 2026-12-24f slice 3):
 * durable named configure/query/status, exact quad-tree leaves over configured points (leaves journaled, point leaf/count exact, duplicate/bad points/bad capacity/bad point refused named) so an agent finds which spatial cell holds nearby sites/tools, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `quadTree({name?, op, points?, capacity?, x?, y?})` with op
 * "configure" | "query" | "status". Configure points 1:1|2:3|3:2|9:1|10:4|12:12|13:9|4:12 capacity 2 over a 16x16 grid journaling 10 leaves; query point 2,2 returns leaf 2,2,4,4 with count 2 exact (duplicate/bad points, bad capacity, bad point refused; query before configure refused). Status reports the leaves/points or empty. Config carries points=/capacity=/leaves= entries, query history carries query=x,y:leaf:count entries.
 * Journaled
 * (`quad-tree-configured` / `quad-tree-queried` / `quad-tree-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts quad-tree list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `QuadTreeRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface QuadTreeSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: string[];
  capacity?: number;
  x?: number;
  y?: number;
}
export interface QuadTreeResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function quadTree(
  spec: QuadTreeSpec,
): QuadTreeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `quadTree spec ${JSON.stringify(spec)} is invalid — write quadTree({ op: "configure", points: ["1:1"], capacity: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("quadTree", withTrapSite(toJsonValue(spec, "quadTree arg"), captureTrapSite())) as QuadTreeResult;
}


// ------------------------------------------------------- piece-table
/**
 * Piece-table trap (PM sequence 2026-12-24f slice 4):
 * durable named configure/query/status, exact piece table over configured original+edits (pieces/document journaled, range substring/pieces touched exact, bad original/bad edits/bad range refused named) so an agent edits long documents without copying the whole text per edit, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `pieceTable({name?, op, original?, edits?, start?, end?})` with op
 * "configure" | "query" | "status". Configure original agentts edits insert:5:durable|delete:0:1|insert:12:end journaling 5 pieces (orig:1:4|add:0:7|orig:5:1|add:7:3|orig:6:1) and document gentdurabletends; query range 2:9 returns substring ntdurab touching 2 pieces exact (bad original, bad edits, bad range refused; query before configure refused). Status reports the pieces/document or empty. Config carries original=/edits=/add=/pieces=/document= entries, query history carries query=start:end:substring entries.
 * Journaled
 * (`piece-table-configured` / `piece-table-queried` / `piece-table-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts piece-table list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `PieceTableRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface PieceTableSpec {
  name?: string;
  op: "configure" | "query" | "status";
  original?: string;
  edits?: string[];
  start?: number;
  end?: number;
}
export interface PieceTableResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function pieceTable(
  spec: PieceTableSpec,
): PieceTableResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `pieceTable spec ${JSON.stringify(spec)} is invalid — write pieceTable({ op: "configure", original: "agentts", edits: ["insert:5:durable"] })`,
    );
  }
  return trapAndRefreshBoundLocals("pieceTable", withTrapSite(toJsonValue(spec, "pieceTable arg"), captureTrapSite())) as PieceTableResult;
}


// ------------------------------------------------------- elias-fano-encoding
/**
 * Elias-fano-encoding trap (PM sequence 2026-12-24f slice 5):
 * durable named configure/query/status, exact Elias-Fano encoding of configured sorted values (high/low bits journaled, index value exact, bad values/bad index refused named) so an agent stores sorted id/posting lists compactly and reads any entry, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `eliasFanoEncoding({name?, op, values?, index?})` with op
 * "configure" | "query" | "status". Configure values 3|7|11|18|25|31|42|50 journaling lowBits 2, high bits 101010010010100010010 and low bits 1111111001111010 (37 bits vs naive 48); query index 5 decodes value 31 exact (high 7, low 3; bad values, bad index refused; query before configure refused). Status reports the bits/naive or empty. Config carries values=/lowBits=/high=/low= entries, query history carries query=index:value entries.
 * Journaled
 * (`elias-fano-encoding-configured` / `elias-fano-encoding-queried` / `elias-fano-encoding-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts elias-fano-encoding list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `EliasFanoEncodingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface EliasFanoEncodingSpec {
  name?: string;
  op: "configure" | "query" | "status";
  values?: number[];
  index?: number;
}
export interface EliasFanoEncodingResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function eliasFanoEncoding(
  spec: EliasFanoEncodingSpec,
): EliasFanoEncodingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `eliasFanoEncoding spec ${JSON.stringify(spec)} is invalid — write eliasFanoEncoding({ op: "configure", values: [3, 7, 11] })`,
    );
  }
  return trapAndRefreshBoundLocals("eliasFanoEncoding", withTrapSite(toJsonValue(spec, "eliasFanoEncoding arg"), captureTrapSite())) as EliasFanoEncodingResult;
}


// ------------------------------------------------------- front-coding
/**
 * Front-coding trap (PM sequence 2026-12-24f slice 6):
 * durable named configure/query/status, exact front coding of configured sorted words (encoded entries journaled, index word/shared prefix exact, bad words/bad block size/bad index refused named) so an agent compresses sorted vocabularies/dictionaries by shared prefixes, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `frontCoding({name?, op, words?, blockSize?, index?})` with op
 * "configure" | "query" | "status". Configure words agent|agentic|agents|broker|brokers|durable|durably|journal|journaled blockSize 3 journaling encoded 0:agent|5:ic|5:s|0:broker|6:s|0:durable|0:durably|0:journal|7:ed (47 encoded bytes, saved 23); query index 8 decodes journaled exact with shared prefix 7 in block 2 (bad words, bad block size, bad index refused; query before configure refused). Status reports the encoded/saved or empty. Config carries words=/blockSize=/encoded= entries, query history carries query=index:word entries.
 * Journaled
 * (`front-coding-configured` / `front-coding-queried` / `front-coding-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts front-coding list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `FrontCodingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface FrontCodingSpec {
  name?: string;
  op: "configure" | "query" | "status";
  words?: string[];
  blockSize?: number;
  index?: number;
}
export interface FrontCodingResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function frontCoding(
  spec: FrontCodingSpec,
): FrontCodingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `frontCoding spec ${JSON.stringify(spec)} is invalid — write frontCoding({ op: "configure", words: ["agent", "agents"], blockSize: 3 })`,
    );
  }
  return trapAndRefreshBoundLocals("frontCoding", withTrapSite(toJsonValue(spec, "frontCoding arg"), captureTrapSite())) as FrontCodingResult;
}


// ------------------------------------------------------- jump-consistent-hash
/**
 * Jump-consistent-hash trap (PM sequence 2026-12-24f slice 7):
 * durable named configure/query/status, exact jump consistent hash over configured buckets+keys (assignments journaled, probe bucket exact, duplicate/bad keys/bad buckets/bad probe refused named) so an agent shards work with minimal remapping when buckets grow, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `jumpConsistentHash({name?, op, buckets?, keys?, probe?})` with op
 * "configure" | "query" | "status". Configure buckets 16 keys alpha|beta|gamma|delta|epsilon|zeta journaling assignments alpha:15|beta:0|gamma:0|delta:4|epsilon:0|zeta:5; query probe theta returns bucket 8 exact (bucket 3 at half buckets; duplicate/bad keys, bad buckets, bad probe refused; query before configure refused). Status reports the assignments/keys or empty. Config carries buckets=/keys=/assignments= entries, query history carries query=probe:bucket entries.
 * Journaled
 * (`jump-consistent-hash-configured` / `jump-consistent-hash-queried` / `jump-consistent-hash-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts jump-consistent-hash list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `JumpConsistentHashRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface JumpConsistentHashSpec {
  name?: string;
  op: "configure" | "query" | "status";
  buckets?: number;
  keys?: string[];
  probe?: string;
}
export interface JumpConsistentHashResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function jumpConsistentHash(
  spec: JumpConsistentHashSpec,
): JumpConsistentHashResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `jumpConsistentHash spec ${JSON.stringify(spec)} is invalid — write jumpConsistentHash({ op: "configure", buckets: 16, keys: ["alpha"] })`,
    );
  }
  return trapAndRefreshBoundLocals("jumpConsistentHash", withTrapSite(toJsonValue(spec, "jumpConsistentHash arg"), captureTrapSite())) as JumpConsistentHashResult;
}


// ------------------------------------------------------- simhash
/**
 * Simhash trap (PM sequence 2026-12-24g slice 1):
 * durable named configure/query/status, exact simhash fingerprints over configured documents (fingerprints journaled, probe fingerprint/nearest/hamming exact, duplicate/bad documents/bad probe refused named) so an agent detects near-duplicate context/docs before spending tokens, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `simhash({name?, op, documents?, probe?})` with op
 * "configure" | "query" | "status". Configure documents alpha|beta|gamma|delta journaling fingerprints alpha:b26c8bd881e923ea|beta:a2608b8881e121e2|gamma:e4226435465d5df4|delta:46e27c8a69db4900; query probe "agent memory journal replay" returns fingerprint 10248900806121e2, nearest beta, hamming 11 exact (duplicate/bad documents, bad probe refused; query before configure refused). Status reports the fingerprints/documents or empty. Config carries documents=/fingerprints= entries, query history carries query=nearest:hamming entries.
 * Journaled
 * (`simhash-configured` / `simhash-queried` / `simhash-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts simhash list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `SimhashRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SimhashSpec {
  name?: string;
  op: "configure" | "query" | "status";
  documents?: string[];
  probe?: string;
}
export interface SimhashResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function simhash(
  spec: SimhashSpec,
): SimhashResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `simhash spec ${JSON.stringify(spec)} is invalid — write simhash({ op: "configure", documents: ["alpha:agent memory"] })`,
    );
  }
  return trapAndRefreshBoundLocals("simhash", withTrapSite(toJsonValue(spec, "simhash arg"), captureTrapSite())) as SimhashResult;
}


// ------------------------------------------------------- bm25
/**
 * Bm25 trap (PM sequence 2026-12-24g slice 2):
 * durable named configure/query/status, exact BM25 ranking over configured documents+query terms (scores journaled, ranked ids/scores exact, duplicate/bad documents/bad query refused named) so an agent retrieves the most relevant docs first, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `bm25({name?, op, documents?, terms?})` with op
 * "configure" | "query" | "status". Configure documents alpha|beta|gamma|delta (lengths 6|4|4|6, avgdl 5.000000); query terms agent|memory returns ranking delta:1.232021|alpha:1.105035|beta:0.388458|gamma:0.000000, top delta exact (k1=1.2, b=0.75; duplicate/bad documents, bad terms refused; query before configure refused). Status reports the lengths/documents or empty. Config carries documents=/lengths=/avgdl= entries, query history carries query=terms:top entries.
 * Journaled
 * (`bm25-configured` / `bm25-queried` / `bm25-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts bm25 list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `Bm25Refusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface Bm25Spec {
  name?: string;
  op: "configure" | "query" | "status";
  documents?: string[];
  terms?: string[];
}
export interface Bm25Result {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function bm25(
  spec: Bm25Spec,
): Bm25Result {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `bm25 spec ${JSON.stringify(spec)} is invalid — write bm25({ op: "configure", documents: ["alpha:agent memory"] })`,
    );
  }
  return trapAndRefreshBoundLocals("bm25", withTrapSite(toJsonValue(spec, "bm25 arg"), captureTrapSite())) as Bm25Result;
}


// ------------------------------------------------------- misra-gries
/**
 * MisraGries trap (PM sequence 2026-12-24g slice 3):
 * durable named configure/query/status, exact Misra-Gries heavy hitters over configured stream+counters (counters journaled, candidate counts exact, bad stream/bad capacity/bad probe refused named) so an agent finds dominant tools/errors in a long stream with bounded memory, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `misraGries({name?, op, capacity?, events?, probe?})` with op
 * "configure" | "query" | "status". Configure capacity 3 over 12 events journaling counters alpha:3|beta:1 (threshold 3); query probe alpha returns count 3 exact (bad capacity, bad events, bad probe refused; query before configure refused). Status reports the counters/threshold or empty. Config carries capacity=/events=/counters= entries, query history carries query=probe:count entries.
 * Journaled
 * (`misra-gries-configured` / `misra-gries-queried` / `misra-gries-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts misra-gries list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `MisraGriesRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface MisraGriesSpec {
  name?: string;
  op: "configure" | "query" | "status";
  capacity?: number;
  events?: string[];
  probe?: string;
}
export interface MisraGriesResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function misraGries(
  spec: MisraGriesSpec,
): MisraGriesResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `misraGries spec ${JSON.stringify(spec)} is invalid — write misraGries({ op: "configure", capacity: 3, events: ["alpha"] })`,
    );
  }
  return trapAndRefreshBoundLocals("misraGries", withTrapSite(toJsonValue(spec, "misraGries arg"), captureTrapSite())) as MisraGriesResult;
}


// ------------------------------------------------------- count-sketch
/**
 * CountSketch trap (PM sequence 2026-12-24g slice 4):
 * durable named configure/query/status, exact count sketch over configured stream (signed counters journaled, item estimate exact, bad stream/bad width/bad depth/bad item refused named) so an agent estimates signed frequencies under collisions, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `countSketch({name?, op, width?, depth?, events?, item?})` with op
 * "configure" | "query" | "status". Configure width 8 depth 3 over 10 events journaling signed counters 0,1,-1,0,0,0,0,0/-1,0,0,1,0,1,-7,0/-2,-4,0,0,-1,1,0,0; query item alpha returns estimate 4 exact (bad width, bad depth, bad events, bad item refused; query before configure refused). Status reports the counters/depth or empty. Config carries width=/depth=/events=/counters= entries, query history carries query=item:estimate entries.
 * Journaled
 * (`count-sketch-configured` / `count-sketch-queried` / `count-sketch-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts count-sketch list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `CountSketchRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface CountSketchSpec {
  name?: string;
  op: "configure" | "query" | "status";
  width?: number;
  depth?: number;
  events?: string[];
  item?: string;
}
export interface CountSketchResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function countSketch(
  spec: CountSketchSpec,
): CountSketchResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `countSketch spec ${JSON.stringify(spec)} is invalid — write countSketch({ op: "configure", width: 8, depth: 3, events: ["alpha"] })`,
    );
  }
  return trapAndRefreshBoundLocals("countSketch", withTrapSite(toJsonValue(spec, "countSketch arg"), captureTrapSite())) as CountSketchResult;
}


// ------------------------------------------------------- multiplicative-weights
/**
 * MultiplicativeWeights trap (PM sequence 2026-12-24g slice 5):
 * durable named configure/query/status, exact multiplicative-weights expert allocation over configured experts+losses (weights journaled, normalized allocation exact, duplicate/bad experts/bad losses/bad rate refused named) so an agent shifts work toward experts/models that keep winning, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `multiplicativeWeights({name?, op, experts?, losses?, rate?, probe?})` with op
 * "configure" | "query" | "status". Configure experts alpha|beta|gamma|delta, rate 0.5, 3 loss rounds journaling allocation alpha:0.373184|beta:0.237953|gamma:0.112401|delta:0.276462; query probe alpha returns allocation 0.373184 rank 1 exact (duplicate/bad experts, bad losses, bad rate, bad probe refused; query before configure refused). Status reports the allocation/rounds or empty. Config carries experts=/rate=/allocation=/rounds= entries, query history carries query=probe:allocation entries.
 * Journaled
 * (`multiplicative-weights-configured` / `multiplicative-weights-queried` / `multiplicative-weights-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts multiplicative-weights list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `MultiplicativeWeightsRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface MultiplicativeWeightsSpec {
  name?: string;
  op: "configure" | "query" | "status";
  experts?: string[];
  losses?: string[];
  rate?: number;
  probe?: string;
}
export interface MultiplicativeWeightsResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function multiplicativeWeights(
  spec: MultiplicativeWeightsSpec,
): MultiplicativeWeightsResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `multiplicativeWeights spec ${JSON.stringify(spec)} is invalid — write multiplicativeWeights({ op: "configure", experts: ["alpha", "beta"], losses: ["0.1,0.4"], rate: 0.5 })`,
    );
  }
  return trapAndRefreshBoundLocals("multiplicativeWeights", withTrapSite(toJsonValue(spec, "multiplicativeWeights arg"), captureTrapSite())) as MultiplicativeWeightsResult;
}


// ------------------------------------------------------- successive-halving
/**
 * SuccessiveHalving trap (PM sequence 2026-12-24g slice 6):
 * durable named configure/query/status, exact successive-halving elimination over configured arms+scores+budget (rounds journaled, survivor/winner exact, duplicate/bad arms/bad scores/bad budget refused named) so an agent spends eval budget on promising candidates and drops losers early, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `successiveHalving({name?, op, arms?, scores?, budget?, probe?})` with op
 * "configure" | "query" | "status". Configure arms alpha|beta|gamma|delta|epsilon|zeta, scores 0.9|0.4|0.7|0.2|0.8|0.5, budget 120 journaling survivors alpha,epsilon,gamma/alpha,epsilon/alpha and pulls alpha:41|beta:6|gamma:20|delta:6|epsilon:41|zeta:6, winner alpha; query probe epsilon returns pulls 41 eliminatedRound 2 exact (duplicate/bad arms, bad scores, bad budget, bad probe refused; query before configure refused). Status reports the winner/pulls or empty. Config carries arms=/budget=/survivors=/pulls=/eliminated=/winner= entries, query history carries query=probe:pulls entries.
 * Journaled
 * (`successive-halving-configured` / `successive-halving-queried` / `successive-halving-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts successive-halving list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `SuccessiveHalvingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SuccessiveHalvingSpec {
  name?: string;
  op: "configure" | "query" | "status";
  arms?: string[];
  scores?: number[];
  budget?: number;
  probe?: string;
}
export interface SuccessiveHalvingResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function successiveHalving(
  spec: SuccessiveHalvingSpec,
): SuccessiveHalvingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `successiveHalving spec ${JSON.stringify(spec)} is invalid — write successiveHalving({ op: "configure", arms: ["alpha", "beta"], scores: [0.9, 0.4], budget: 120 })`,
    );
  }
  return trapAndRefreshBoundLocals("successiveHalving", withTrapSite(toJsonValue(spec, "successiveHalving arg"), captureTrapSite())) as SuccessiveHalvingResult;
}


// ------------------------------------------------------- gumbel-topk
/**
 * GumbelTopk trap (PM sequence 2026-12-24g slice 7):
 * durable named configure/query/status, exact Gumbel-top-k sampling without replacement over configured items+weights+seed (perturbed scores journaled, sampled order exact, duplicate/bad items/bad weights/bad k/bad seed refused named) so an agent draws diverse candidate sets reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `gumbelTopk({name?, op, items?, weights?, seed?, k?})` with op
 * "configure" | "query" | "status". Configure items alpha|beta|gamma|delta|epsilon|zeta, weights 1|2|3|4|5|6, seed 42 journaling perturbed alpha:1.207336|beta:0.087116|gamma:0.853336|delta:1.321856|epsilon:0.424839|zeta:3.748624 and order zeta|delta|alpha|gamma|epsilon|beta; query k 3 returns sampled zeta|delta|alpha exact (duplicate/bad items, bad weights, bad seed, bad k refused; query before configure refused). Status reports the order/seed or empty. Config carries items=/weights=/seed=/perturbed=/order= entries, query history carries query=kK:top entries.
 * Journaled
 * (`gumbel-topk-configured` / `gumbel-topk-queried` / `gumbel-topk-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts gumbel-topk list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `GumbelTopkRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface GumbelTopkSpec {
  name?: string;
  op: "configure" | "query" | "status";
  items?: string[];
  weights?: number[];
  seed?: number;
  k?: number;
}
export interface GumbelTopkResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function gumbelTopk(
  spec: GumbelTopkSpec,
): GumbelTopkResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `gumbelTopk spec ${JSON.stringify(spec)} is invalid — write gumbelTopk({ op: "configure", items: ["alpha", "beta"], weights: [1, 2], seed: 42 })`,
    );
  }
  return trapAndRefreshBoundLocals("gumbelTopk", withTrapSite(toJsonValue(spec, "gumbelTopk arg"), captureTrapSite())) as GumbelTopkResult;
}


// ------------------------------------------------------- epsilon-greedy
/**
 * EpsilonGreedy trap (PM sequence 2026-12-24h slice 1):
 * durable named configure/query/status, exact epsilon-greedy arm selection over configured arms+rewards+epsilon+seed (pulls/estimates journaled, chosen arm exact, duplicate/bad arms/bad rewards/bad epsilon/bad seed refused named) so an agent balances exploring new tools/models vs exploiting the best-known one, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `epsilonGreedy({name?, op, arms?, rewards?, pulls?, epsilon?, seed?, step?})` with op
 * "configure" | "query" | "status". Configure arms alpha|beta|gamma|delta, rewards 0.1|0.5|0.3|0.9, pulls 10|5|8|2, epsilon 0.25, seed 42 journaling estimates alpha:0.100000|beta:0.500000|gamma:0.300000|delta:0.900000 and best delta; query step 4 returns chosen alpha mode explore u 0.038030 exact (duplicate/bad arms, bad rewards, bad pulls, bad epsilon, bad seed, bad step refused; query before configure refused). Status reports the best/epsilon or empty. Config carries arms=/rewards=/pulls=/epsilon=/seed=/estimates=/best= entries, query history carries query=stepS:arm entries.
 * Journaled
 * (`epsilon-greedy-configured` / `epsilon-greedy-queried` / `epsilon-greedy-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts epsilon-greedy list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `EpsilonGreedyRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface EpsilonGreedySpec {
  name?: string;
  op: "configure" | "query" | "status";
  arms?: string[];
  rewards?: number[];
  pulls?: number[];
  epsilon?: number;
  seed?: number;
  step?: number;
}
export interface EpsilonGreedyResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function epsilonGreedy(
  spec: EpsilonGreedySpec,
): EpsilonGreedyResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `epsilonGreedy spec ${JSON.stringify(spec)} is invalid — write epsilonGreedy({ op: "configure", arms: ["alpha", "beta"], rewards: [0.1, 0.9], pulls: [3, 1], epsilon: 0.25, seed: 42 })`,
    );
  }
  return trapAndRefreshBoundLocals("epsilonGreedy", withTrapSite(toJsonValue(spec, "epsilonGreedy arg"), captureTrapSite())) as EpsilonGreedyResult;
}


// ------------------------------------------------------- nucleus-sampling
/**
 * NucleusSampling trap (PM sequence 2026-12-24h slice 2):
 * durable named configure/query/status, exact top-p nucleus over configured token logits+topP (sorted probabilities journaled, nucleus set/cutoff exact, duplicate/bad tokens/bad logits/bad topP refused named) so an agent bounds generation candidate sets reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `nucleusSampling({name?, op, tokens?, logits?, topP?, probe?})` with op
 * "configure" | "query" | "status". Configure tokens alpha|beta|gamma|delta|epsilon|zeta, logits 3|2|1|0|-1|0.5, topP 0.9 journaling probs alpha:0.604813|beta:0.222498|gamma:0.081853|delta:0.030112|epsilon:0.011078|zeta:0.049646, sorted alpha|beta|gamma|zeta|delta|epsilon, nucleus alpha|beta|gamma, cumulative 0.909164; query probe gamma returns in 1 prob 0.081853 rank 3 exact (duplicate/bad tokens, bad logits, bad topP, bad probe refused; query before configure refused). Status reports the nucleus/cumulative or empty. Config carries tokens=/logits=/topP=/probs=/sorted=/nucleus=/cumulative= entries, query history carries query=probe:in entries.
 * Journaled
 * (`nucleus-sampling-configured` / `nucleus-sampling-queried` / `nucleus-sampling-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts nucleus-sampling list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `NucleusSamplingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface NucleusSamplingSpec {
  name?: string;
  op: "configure" | "query" | "status";
  tokens?: string[];
  logits?: number[];
  topP?: number;
  probe?: string;
}
export interface NucleusSamplingResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function nucleusSampling(
  spec: NucleusSamplingSpec,
): NucleusSamplingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `nucleusSampling spec ${JSON.stringify(spec)} is invalid — write nucleusSampling({ op: "configure", tokens: ["alpha", "beta"], logits: [2, 1], topP: 0.9 })`,
    );
  }
  return trapAndRefreshBoundLocals("nucleusSampling", withTrapSite(toJsonValue(spec, "nucleusSampling arg"), captureTrapSite())) as NucleusSamplingResult;
}


// ------------------------------------------------------- attention
/**
 * Attention trap (PM sequence 2026-12-24h slice 3):
 * durable named configure/query/status, exact scaled dot-product attention over configured query/keys/values (weights journaled, output vector exact, dimension mismatch/bad vectors refused named) so an agent weights context pieces by relevance reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `attention({name?, op, q?, keys?, values?, probe?})` with op
 * "configure" | "query" | "status". Configure q 1|0|1, keys 1,0,0;0,1,0;1,1,1;0,0,2, values 1,2;3,4;5,6;7,8 journaling weights 0.195160|0.109560|0.347640|0.347640 and output 4.695523|5.695523; query probe 3 returns weight 0.347640 exact (bad q, bad keys, bad values, bad probe refused; query before configure refused). Status reports the output/weights or empty. Config carries q=/keys=/values=/weights=/output= entries, query history carries query=probeP:weight entries.
 * Journaled
 * (`attention-configured` / `attention-queried` / `attention-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts attention list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `AttentionRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface AttentionSpec {
  name?: string;
  op: "configure" | "query" | "status";
  q?: number[];
  keys?: number[][];
  values?: number[][];
  probe?: number;
}
export interface AttentionResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function attention(
  spec: AttentionSpec,
): AttentionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `attention spec ${JSON.stringify(spec)} is invalid — write attention({ op: "configure", q: [1, 0], keys: [[1, 0], [0, 1]], values: [[1, 2], [3, 4]] })`,
    );
  }
  return trapAndRefreshBoundLocals("attention", withTrapSite(toJsonValue(spec, "attention arg"), captureTrapSite())) as AttentionResult;
}


// ------------------------------------------------------- particle-filter
/**
 * ParticleFilter trap (PM sequence 2026-12-24h slice 4):
 * durable named configure/query/status, exact particle filter over configured particles+observations+seed (weights/resample journaled, estimate exact, bad particles/bad observations/bad seed refused named) so an agent tracks a hidden state from noisy tool observations, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `particleFilter({name?, op, particles?, observations?, seed?, probe?})` with op
 * "configure" | "query" | "status". Configure particles -2|-1|0|1|2|3, observations 0.8|1.1, seed 42 journaling weights 0.000094|0.012589|0.228799|0.562755|0.187325|0.008439, resampled 0|1|1|1|1|2, estimate 1.000000, ess 2.473032; query probe 1 returns count 4 exact (bad particles, bad observations, bad seed, bad probe refused; query before configure refused). Status reports the estimate/ess or empty. Config carries particles=/observations=/seed=/weights=/resampled=/estimate=/ess= entries, query history carries query=probeP:count entries.
 * Journaled
 * (`particle-filter-configured` / `particle-filter-queried` / `particle-filter-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts particle-filter list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ParticleFilterRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ParticleFilterSpec {
  name?: string;
  op: "configure" | "query" | "status";
  particles?: number[];
  observations?: number[];
  seed?: number;
  probe?: number;
}
export interface ParticleFilterResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function particleFilter(
  spec: ParticleFilterSpec,
): ParticleFilterResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `particleFilter spec ${JSON.stringify(spec)} is invalid — write particleFilter({ op: "configure", particles: [-1, 0, 1], observations: [0.5], seed: 42 })`,
    );
  }
  return trapAndRefreshBoundLocals("particleFilter", withTrapSite(toJsonValue(spec, "particleFilter arg"), captureTrapSite())) as ParticleFilterResult;
}


// ------------------------------------------------------- pid-controller
/**
 * PidController trap (PM sequence 2026-12-24h slice 5):
 * durable named configure/query/status, exact PID control over configured gains+setpoint+measurements (integral/derivative journaled, control outputs exact, bad gains/bad setpoint/bad measurements refused named) so an agent steers a metric to target without oscillation, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `pidController({name?, op, gains?, setpoint?, measurements?, probe?})` with op
 * "configure" | "query" | "status". Configure gains 2|0.5|0.1, setpoint 10, measurements 6|7|8.5|9.5|10.2 journaling errors 4.000000|3.000000|1.500000|0.500000|-0.200000, integral 8.800000, outputs 10.000000|9.400000|7.100000|5.400000|3.930000; query probe 3 returns output 7.100000 exact (bad gains, bad setpoint, bad measurements, bad probe refused; query before configure refused). Status reports the outputs/integral or empty. Config carries gains=/setpoint=/measurements=/errors=/integral=/outputs= entries, query history carries query=probeP:output entries.
 * Journaled
 * (`pid-controller-configured` / `pid-controller-queried` / `pid-controller-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts pid-controller list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `PidControllerRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface PidControllerSpec {
  name?: string;
  op: "configure" | "query" | "status";
  gains?: number[];
  setpoint?: number;
  measurements?: number[];
  probe?: number;
}
export interface PidControllerResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function pidController(
  spec: PidControllerSpec,
): PidControllerResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `pidController spec ${JSON.stringify(spec)} is invalid — write pidController({ op: "configure", gains: [2, 0.5, 0.1], setpoint: 10, measurements: [6, 7] })`,
    );
  }
  return trapAndRefreshBoundLocals("pidController", withTrapSite(toJsonValue(spec, "pidController arg"), captureTrapSite())) as PidControllerResult;
}


// ------------------------------------------------------- xor-filter
/**
 * XorFilter trap (PM sequence 2026-12-24h slice 6):
 * durable named configure/query/status, exact xor filter over configured keys (fingerprint array journaled, membership exact for members, duplicate/bad keys/bad probe refused named) so an agent tests set membership in bounded memory before expensive lookups, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `xorFilter({name?, op, keys?, probe?})` with op
 * "configure" | "query" | "status". Configure keys alpha|beta|gamma|delta|epsilon|zeta journaling segment 4, attempt 0, fingerprints 0|151|17|59|22|0|0|174|0|174|0|0; query probe alpha returns member 1 exact (duplicate/bad keys, bad probe refused; query before configure refused). Status reports the fingerprints/segment or empty. Config carries keys=/segment=/attempt=/fingerprints= entries, query history carries query=probe:member entries.
 * Journaled
 * (`xor-filter-configured` / `xor-filter-queried` / `xor-filter-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts xor-filter list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `XorFilterRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface XorFilterSpec {
  name?: string;
  op: "configure" | "query" | "status";
  keys?: string[];
  probe?: string;
}
export interface XorFilterResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function xorFilter(
  spec: XorFilterSpec,
): XorFilterResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `xorFilter spec ${JSON.stringify(spec)} is invalid — write xorFilter({ op: "configure", keys: ["alpha", "beta"] })`,
    );
  }
  return trapAndRefreshBoundLocals("xorFilter", withTrapSite(toJsonValue(spec, "xorFilter arg"), captureTrapSite())) as XorFilterResult;
}


// ------------------------------------------------------- smith-waterman
/**
 * SmithWaterman trap (PM sequence 2026-12-24h slice 7):
 * durable named configure/query/status, exact Smith-Waterman local alignment over configured sequences+scores (DP optimum journaled, best local score/alignment exact, bad sequences/bad scores refused named) so an agent finds the best-matching fragment between two texts/logs, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `smithWaterman({name?, op, seqA?, seqB?, scores?, probe?})` with op
 * "configure" | "query" | "status". Configure seqA acgtacgtac, seqB acgttacgt, scores 2|-1|-2 journaling best 14, alignedA acg-tacgt, alignedB acgttacgt; query probe 10 returns best 14 above 1 exact (bad seqA, bad seqB, bad scores, bad probe refused; query before configure refused). Status reports the best/alignment or empty. Config carries seqA=/seqB=/scores=/best=/alignedA=/alignedB= entries, query history carries query=probeP:best entries.
 * Journaled
 * (`smith-waterman-configured` / `smith-waterman-queried` / `smith-waterman-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts smith-waterman list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `SmithWatermanRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface SmithWatermanSpec {
  name?: string;
  op: "configure" | "query" | "status";
  seqA?: string;
  seqB?: string;
  scores?: number[];
  probe?: number;
}
export interface SmithWatermanResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function smithWaterman(
  spec: SmithWatermanSpec,
): SmithWatermanResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `smithWaterman spec ${JSON.stringify(spec)} is invalid — write smithWaterman({ op: "configure", seqA: "acgt", seqB: "acgt", scores: [2, -1, -2] })`,
    );
  }
  return trapAndRefreshBoundLocals("smithWaterman", withTrapSite(toJsonValue(spec, "smithWaterman arg"), captureTrapSite())) as SmithWatermanResult;
}


// ------------------------------------------------------- tf-idf
/**
 * TfIdf trap (PM sequence 2026-12-24i slice 1):
 * durable named configure/query/status, exact TF-IDF over configured docs+query (term weights journaled, ranked docs exact, duplicate/bad docs/bad query refused named) so an agent ranks context/docs by relevance reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `tfIdf({name?, op, docs?, terms?, probe?})` with op
 * "configure" | "query" | "status". Configure docs cat,sat,mat;dog,sat;cat,dog,cat,bird;fish,swim, terms cat|sat journaling weights cat:1.510826|sat:1.510826 and ranking doc1:1.007217|doc2:0.755413|doc3:0.755413|doc4:0.000000; query probe 1 returns doc1 score 1.007217 exact (duplicate docs, bad docs, bad terms, bad probe refused; query before configure refused). Status reports the ranking/weights or empty. Config carries docs=/terms=/weights=/ranking= entries, query history carries query=probeP:docD:score entries.
 * Journaled
 * (`tf-idf-configured` / `tf-idf-queried` / `tf-idf-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts tf-idf list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `TfIdfRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface TfIdfSpec {
  name?: string;
  op: "configure" | "query" | "status";
  docs?: string[][];
  terms?: string[];
  probe?: number;
}
export interface TfIdfResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function tfIdf(
  spec: TfIdfSpec,
): TfIdfResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `tfIdf spec ${JSON.stringify(spec)} is invalid — write tfIdf({ op: "configure", docs: [["cat", "sat"]], terms: ["cat"] })`,
    );
  }
  return trapAndRefreshBoundLocals("tfIdf", withTrapSite(toJsonValue(spec, "tfIdf arg"), captureTrapSite())) as TfIdfResult;
}


// ------------------------------------------------------- cosine-similarity
/**
 * CosineSimilarity trap (PM sequence 2026-12-24i slice 2):
 * durable named configure/query/status, exact cosine similarities over configured vectors+query (norms/scores journaled, ranking exact, dimension mismatch/zero/bad vectors refused named) so an agent finds nearest context/examples reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `cosineSimilarity({name?, op, vectors?, queryVec?, probe?})` with op
 * "configure" | "query" | "status". Configure vectors 1,0;1,1;0,2;2,1, queryVec 1|1 journaling norms 1.000000|1.414214|2.000000|2.236068 and ranking vec2:1.000000|vec4:0.948683|vec1:0.707107|vec3:0.707107; query probe 1 returns vec2 score 1.000000 exact (dimension mismatch, zero vector, bad vectors, bad queryVec, bad probe refused; query before configure refused). Status reports the ranking/norms or empty. Config carries vectors=/queryVec=/norms=/ranking= entries, query history carries query=probeP:vecV:score entries.
 * Journaled
 * (`cosine-similarity-configured` / `cosine-similarity-queried` / `cosine-similarity-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts cosine-similarity list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `CosineSimilarityRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface CosineSimilaritySpec {
  name?: string;
  op: "configure" | "query" | "status";
  vectors?: number[][];
  queryVec?: number[];
  probe?: number;
}
export interface CosineSimilarityResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function cosineSimilarity(
  spec: CosineSimilaritySpec,
): CosineSimilarityResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `cosineSimilarity spec ${JSON.stringify(spec)} is invalid — write cosineSimilarity({ op: "configure", vectors: [[1, 0], [0, 1]], queryVec: [1, 1] })`,
    );
  }
  return trapAndRefreshBoundLocals("cosineSimilarity", withTrapSite(toJsonValue(spec, "cosineSimilarity arg"), captureTrapSite())) as CosineSimilarityResult;
}


// ------------------------------------------------------- gaussian-elimination
/**
 * GaussianElimination trap (PM sequence 2026-12-24i slice 3):
 * durable named configure/query/status, exact linear-system solve over configured matrix+rhs (pivots/solution journaled, singular/bad matrix/bad rhs refused named) so an agent solves allocation/constraint equations reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `gaussianElimination({name?, op, matrix?, rhs?, probe?})` with op
 * "configure" | "query" | "status". Configure matrix 2,1,-1;-3,-1,2;-2,1,2, rhs 8|-11|-3 journaling pivots 2|3|3 and solution 2.000000|3.000000|-1.000000; query probe 2 returns x2 3.000000 exact (singular matrix, bad matrix, bad rhs, bad probe refused; query before configure refused). Status reports the solution/pivots or empty. Config carries matrix=/rhs=/pivots=/solution= entries, query history carries query=probeP:xI:value entries.
 * Journaled
 * (`gaussian-elimination-configured` / `gaussian-elimination-queried` / `gaussian-elimination-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts gaussian-elimination list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `GaussianEliminationRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface GaussianEliminationSpec {
  name?: string;
  op: "configure" | "query" | "status";
  matrix?: number[][];
  rhs?: number[];
  probe?: number;
}
export interface GaussianEliminationResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function gaussianElimination(
  spec: GaussianEliminationSpec,
): GaussianEliminationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `gaussianElimination spec ${JSON.stringify(spec)} is invalid — write gaussianElimination({ op: "configure", matrix: [[2, 0], [0, 2]], rhs: [4, 6] })`,
    );
  }
  return trapAndRefreshBoundLocals("gaussianElimination", withTrapSite(toJsonValue(spec, "gaussianElimination arg"), captureTrapSite())) as GaussianEliminationResult;
}


// ------------------------------------------------------- needleman-wunsch
/**
 * NeedlemanWunsch trap (PM sequence 2026-12-24i slice 4):
 * durable named configure/query/status, exact global alignment over configured sequences+scores (DP optimum journaled, alignment exact, bad sequences/scores refused named) so an agent compares full texts/logs reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `needlemanWunsch({name?, op, seqA?, seqB?, scores?, probe?})` with op
 * "configure" | "query" | "status". Configure seqA acgtacgt, seqB acgttacgt, scores 2|-1|-2 journaling score 14, alignedA acg-tacgt, alignedB acgttacgt; query probe 10 returns score 14 above 1 exact (bad seqA, bad seqB, bad scores, bad probe refused; query before configure refused). Status reports the score/alignment or empty. Config carries seqA=/seqB=/scores=/score=/alignedA=/alignedB= entries, query history carries query=probeP:score entries.
 * Journaled
 * (`needleman-wunsch-configured` / `needleman-wunsch-queried` / `needleman-wunsch-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts needleman-wunsch list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `NeedlemanWunschRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface NeedlemanWunschSpec {
  name?: string;
  op: "configure" | "query" | "status";
  seqA?: string;
  seqB?: string;
  scores?: number[];
  probe?: number;
}
export interface NeedlemanWunschResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function needlemanWunsch(
  spec: NeedlemanWunschSpec,
): NeedlemanWunschResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `needlemanWunsch spec ${JSON.stringify(spec)} is invalid — write needlemanWunsch({ op: "configure", seqA: "acgt", seqB: "acgt", scores: [2, -1, -2] })`,
    );
  }
  return trapAndRefreshBoundLocals("needlemanWunsch", withTrapSite(toJsonValue(spec, "needlemanWunsch arg"), captureTrapSite())) as NeedlemanWunschResult;
}


// ------------------------------------------------------- hierarchical-clustering
/**
 * HierarchicalClustering trap (PM sequence 2026-12-24i slice 5):
 * durable named configure/query/status, exact agglomerative clustering over configured points+linkage+cluster count (merges journaled, clusters exact, duplicate/bad points/bad linkage/count refused named) so an agent groups similar tasks/errors reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `hierarchicalClustering({name?, op, points?, linkage?, clusterCount?, probe?})` with op
 * "configure" | "query" | "status". Configure points 0,0;1,0;10,10;11,10;5,5, linkage complete, clusterCount 2 journaling merges 1+2@1.000000|3+4@1.000000|1,2+5@7.071068 and clusters 1,2,5|3,4; query probe 1 returns cluster 1 size 3 exact (duplicate points, bad points, bad linkage, bad clusterCount, bad probe refused; query before configure refused). Status reports the clusters/merges or empty. Config carries points=/linkage=/clusterCount=/merges=/clusters= entries, query history carries query=probeP:sizeS entries.
 * Journaled
 * (`hierarchical-clustering-configured` / `hierarchical-clustering-queried` / `hierarchical-clustering-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts hierarchical-clustering list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `HierarchicalClusteringRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface HierarchicalClusteringSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  linkage?: string;
  clusterCount?: number;
  probe?: number;
}
export interface HierarchicalClusteringResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function hierarchicalClustering(
  spec: HierarchicalClusteringSpec,
): HierarchicalClusteringResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `hierarchicalClustering spec ${JSON.stringify(spec)} is invalid — write hierarchicalClustering({ op: "configure", points: [[0, 0], [1, 0], [9, 9]], linkage: "complete", clusterCount: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("hierarchicalClustering", withTrapSite(toJsonValue(spec, "hierarchicalClustering arg"), captureTrapSite())) as HierarchicalClusteringResult;
}


// ------------------------------------------------------- apriori
/**
 * Apriori trap (PM sequence 2026-12-24i slice 6):
 * durable named configure/query/status, exact frequent itemsets/rules over configured transactions+support+confidence (itemsets journaled, rules exact, duplicate/bad transactions/bad thresholds refused named) so an agent mines co-occurring tools/errors reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `apriori({name?, op, transactions?, minSupport?, minConfidence?, probe?})` with op
 * "configure" | "query" | "status". Configure 5 transactions (bread+milk; bread+diaper+beer+eggs; milk+diaper+beer+cola; bread+milk+diaper+beer; bread+milk+diaper+cola), minSupport 2, minConfidence 0.6 journaling 17 frequent itemsets (beer:3|bread:4|cola:2|diaper:4|milk:4|beer+bread:2|beer+diaper:3|beer+milk:2|bread+diaper:3|bread+milk:3|cola+diaper:2|cola+milk:2|diaper+milk:3|beer+bread+diaper:2|beer+diaper+milk:2|bread+diaper+milk:2|cola+diaper+milk:2) and 24 rules; query probe 2 returns beer->diaper confidence 1.000000 exact (duplicate transactions, bad transactions, bad minSupport, bad minConfidence, bad probe refused; query before configure refused). Status reports the rules/itemsets or empty. Config carries transactions=/minSupport=/minConfidence=/itemsets=/rules= entries, query history carries query=probeP:rule:confidence entries.
 * Journaled
 * (`apriori-configured` / `apriori-queried` / `apriori-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts apriori list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `AprioriRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface AprioriSpec {
  name?: string;
  op: "configure" | "query" | "status";
  transactions?: string[][];
  minSupport?: number;
  minConfidence?: number;
  probe?: number;
}
export interface AprioriResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function apriori(
  spec: AprioriSpec,
): AprioriResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `apriori spec ${JSON.stringify(spec)} is invalid — write apriori({ op: "configure", transactions: [["bread", "milk"], ["bread"]], minSupport: 1, minConfidence: 0.5 })`,
    );
  }
  return trapAndRefreshBoundLocals("apriori", withTrapSite(toJsonValue(spec, "apriori arg"), captureTrapSite())) as AprioriResult;
}


// ------------------------------------------------------- isolation-forest
/**
 * IsolationForest trap (PM sequence 2026-12-24i slice 7):
 * durable named configure/query/status, exact deterministic isolation scoring over configured points+trees+seed (path lengths journaled, anomaly ranking exact, duplicate/bad points/bad trees/seed refused named) so an agent flags anomalous runs reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `isolationForest({name?, op, points?, trees?, seed?, probe?})` with op
 * "configure" | "query" | "status". Configure points 0,0;1,1;2,1;1,2;2,2;10,10, trees 8, seed 42 journaling paths 2.375000|3.875000|3.875000|3.375000|3.375000|1.250000 and ranking point6:0.741730|point1:0.566848|point4:0.446337|point5:0.446337|point2:0.396061|point3:0.396061; query probe 1 returns point6 score 0.741730 exact (duplicate points, bad points, bad trees, bad seed, bad probe refused; query before configure refused). Status reports the ranking/paths or empty. Config carries points=/trees=/seed=/paths=/ranking= entries, query history carries query=probeP:pointI:score entries.
 * Journaled
 * (`isolation-forest-configured` / `isolation-forest-queried` / `isolation-forest-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts isolation-forest list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `IsolationForestRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface IsolationForestSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  trees?: number;
  seed?: number;
  probe?: number;
}
export interface IsolationForestResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function isolationForest(
  spec: IsolationForestSpec,
): IsolationForestResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `isolationForest spec ${JSON.stringify(spec)} is invalid — write isolationForest({ op: "configure", points: [[0, 0], [1, 1], [9, 9]], trees: 8, seed: 42 })`,
    );
  }
  return trapAndRefreshBoundLocals("isolationForest", withTrapSite(toJsonValue(spec, "isolationForest arg"), captureTrapSite())) as IsolationForestResult;
}


// ------------------------------------------------------- power-iteration
/**
 * PowerIteration trap (PM sequence 2026-12-24j slice 1):
 * durable named configure/query/status, exact dominant eigenvector/eigenvalue over configured matrix+iterations (vector journaled, eigenvalue exact, bad/zero matrix/bad iterations refused named) so an agent ranks influence/importance reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `powerIteration({name?, op, matrix?, iterations?, probe?})` with op
 * "configure" | "query" | "status". Configure matrix 4,1/2,3, iterations 50 journaling vector component1:0.707107|component2:0.707107 and eigenvalue 5.000000; query probe 1 returns component1 0.707107 exact (bad matrix, zero matrix, bad iterations, bad probe refused; query before configure refused). Status reports the vector/eigenvalue or empty. Config carries matrix=/iterations=/result=/eigenvalue= entries, query history carries query=probeP:componentI:value entries.
 * Journaled
 * (`power-iteration-configured` / `power-iteration-queried` / `power-iteration-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts power-iteration list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `PowerIterationRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface PowerIterationSpec {
  name?: string;
  op: "configure" | "query" | "status";
  matrix?: number[][];
  iterations?: number;
  probe?: number;
}
export interface PowerIterationResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function powerIteration(
  spec: PowerIterationSpec,
): PowerIterationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `powerIteration spec ${JSON.stringify(spec)} is invalid — write powerIteration({ op: "configure", matrix: [[4, 1], [2, 3]], iterations: 50 })`,
    );
  }
  return trapAndRefreshBoundLocals("powerIteration", withTrapSite(toJsonValue(spec, "powerIteration arg"), captureTrapSite())) as PowerIterationResult;
}


// ------------------------------------------------------- conjugate-gradient
/**
 * ConjugateGradient trap (PM sequence 2026-12-24j slice 2):
 * durable named configure/query/status, exact SPD linear solve over configured matrix+rhs (solution/residual journaled, solution exact, bad/non-symmetric/non-positive-definite matrix/bad rhs refused named) so an agent solves allocation/constraint systems reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `conjugateGradient({name?, op, matrix?, rhs?, probe?})` with op
 * "configure" | "query" | "status". Configure matrix 4,1/1,3, rhs 1,2 journaling solution component1:0.090909|component2:0.636364, residual 0.000000 in 2 iterations; query probe 1 returns component1 0.090909 exact (bad matrix, non-symmetric matrix, non-positive-definite matrix, bad rhs, bad probe refused; query before configure refused). Status reports the solution/residual or empty. Config carries matrix=/rhs=/result=/residual=/iterations= entries, query history carries query=probeP:componentI:value entries.
 * Journaled
 * (`conjugate-gradient-configured` / `conjugate-gradient-queried` / `conjugate-gradient-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts conjugate-gradient list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ConjugateGradientRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ConjugateGradientSpec {
  name?: string;
  op: "configure" | "query" | "status";
  matrix?: number[][];
  rhs?: number[];
  probe?: number;
}
export interface ConjugateGradientResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function conjugateGradient(
  spec: ConjugateGradientSpec,
): ConjugateGradientResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `conjugateGradient spec ${JSON.stringify(spec)} is invalid — write conjugateGradient({ op: "configure", matrix: [[4, 1], [1, 3]], rhs: [1, 2] })`,
    );
  }
  return trapAndRefreshBoundLocals("conjugateGradient", withTrapSite(toJsonValue(spec, "conjugateGradient arg"), captureTrapSite())) as ConjugateGradientResult;
}


// ------------------------------------------------------- cholesky-decomposition
/**
 * CholeskyDecomposition trap (PM sequence 2026-12-24j slice 3):
 * durable named configure/query/status, exact SPD Cholesky factor over configured matrix (lower factor journaled, factor exact, bad/non-symmetric/non-positive-definite matrix refused named) so an agent factors covariance/similarity matrices reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `choleskyDecomposition({name?, op, matrix?, probe?})` with op
 * "configure" | "query" | "status". Configure matrix 4,2/2,5 journaling factor row1:2.000000,0.000000|row2:1.000000,2.000000 and diagonal product 4.000000; query probe 1 returns row1 2.000000,0.000000 exact (bad matrix, non-symmetric matrix, non-positive-definite matrix, bad probe refused; query before configure refused). Status reports the factor/diagonal product or empty. Config carries matrix=/result=/diagonalProduct= entries, query history carries query=probeP:rowI:values entries.
 * Journaled
 * (`cholesky-decomposition-configured` / `cholesky-decomposition-queried` / `cholesky-decomposition-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts cholesky-decomposition list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `CholeskyDecompositionRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface CholeskyDecompositionSpec {
  name?: string;
  op: "configure" | "query" | "status";
  matrix?: number[][];
  probe?: number;
}
export interface CholeskyDecompositionResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function choleskyDecomposition(
  spec: CholeskyDecompositionSpec,
): CholeskyDecompositionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `choleskyDecomposition spec ${JSON.stringify(spec)} is invalid — write choleskyDecomposition({ op: "configure", matrix: [[4, 2], [2, 5]] })`,
    );
  }
  return trapAndRefreshBoundLocals("choleskyDecomposition", withTrapSite(toJsonValue(spec, "choleskyDecomposition arg"), captureTrapSite())) as CholeskyDecompositionResult;
}


// ------------------------------------------------------- karatsuba-multiplication
/**
 * KaratsubaMultiplication trap (PM sequence 2026-12-24j slice 4):
 * durable named configure/query/status, exact big-integer product over configured left+right digit strings (product/leaf-multiplications journaled, product exact beyond float53, bad/leading-zero operands refused named) so an agent does exact billing/count arithmetic reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `karatsubaMultiplication({name?, op, left?, right?, probe?})` with op
 * "configure" | "query" | "status". Configure left 123456789123456789, right 987654321987654321 journaling product 121932631356500531347203169112635269 (36 digits, 19 leaf multiplications); query probe 1 returns the product exact, value is its digit count 36 (bad left, bad right, leading-zero operand, bad probe refused; query before configure refused). Status reports the product/digits or empty. Config carries left=/right=/result=/digits=/leafMultiplications= entries, query history carries query=probeP:product:digits entries.
 * Journaled
 * (`karatsuba-multiplication-configured` / `karatsuba-multiplication-queried` / `karatsuba-multiplication-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts karatsuba-multiplication list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `KaratsubaMultiplicationRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface KaratsubaMultiplicationSpec {
  name?: string;
  op: "configure" | "query" | "status";
  left?: string;
  right?: string;
  probe?: number;
}
export interface KaratsubaMultiplicationResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function karatsubaMultiplication(
  spec: KaratsubaMultiplicationSpec,
): KaratsubaMultiplicationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `karatsubaMultiplication spec ${JSON.stringify(spec)} is invalid — write karatsubaMultiplication({ op: "configure", left: "123456789123456789", right: "987654321987654321" })`,
    );
  }
  return trapAndRefreshBoundLocals("karatsubaMultiplication", withTrapSite(toJsonValue(spec, "karatsubaMultiplication arg"), captureTrapSite())) as KaratsubaMultiplicationResult;
}


// ------------------------------------------------------- strassen-multiplication
/**
 * StrassenMultiplication trap (PM sequence 2026-12-24j slice 5):
 * durable named configure/query/status, exact Strassen matrix product over configured left+right power-of-two matrices (product/seven products journaled, product exact, bad/mismatched/non-power-of-two matrices refused named) so an agent multiplies score matrices reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `strassenMultiplication({name?, op, left?, right?, probe?})` with op
 * "configure" | "query" | "status". Configure left 1,2/3,4, right 5,6/7,8 journaling product row1:19.000000,22.000000|row2:43.000000,50.000000 and products 65.000000|35.000000|-2.000000|8.000000|24.000000|22.000000|-30.000000; query probe 1 returns row1 19.000000,22.000000 exact (bad left, bad right, dimension mismatch, non-power-of-two, bad probe refused; query before configure refused). Status reports the product/products or empty. Config carries left=/right=/result=/products= entries, query history carries query=probeP:rowI:values entries.
 * Journaled
 * (`strassen-multiplication-configured` / `strassen-multiplication-queried` / `strassen-multiplication-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts strassen-multiplication list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `StrassenMultiplicationRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface StrassenMultiplicationSpec {
  name?: string;
  op: "configure" | "query" | "status";
  left?: number[][];
  right?: number[][];
  probe?: number;
}
export interface StrassenMultiplicationResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function strassenMultiplication(
  spec: StrassenMultiplicationSpec,
): StrassenMultiplicationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `strassenMultiplication spec ${JSON.stringify(spec)} is invalid — write strassenMultiplication({ op: "configure", left: [[1, 2], [3, 4]], right: [[5, 6], [7, 8]] })`,
    );
  }
  return trapAndRefreshBoundLocals("strassenMultiplication", withTrapSite(toJsonValue(spec, "strassenMultiplication arg"), captureTrapSite())) as StrassenMultiplicationResult;
}


// ------------------------------------------------------- gauss-seidel
/**
 * GaussSeidel trap (PM sequence 2026-12-24j slice 6):
 * durable named configure/query/status, exact fixed-sweep Gauss-Seidel solve over configured matrix+rhs+iterations (solution/residual journaled, solution exact, bad matrix/zero diagonal/bad rhs/bad iterations refused named) so an agent refines estimates deterministically, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `gaussSeidel({name?, op, matrix?, rhs?, iterations?, probe?})` with op
 * "configure" | "query" | "status". Configure matrix 5,2/1,4, rhs 7,6, iterations 25 journaling solution component1:0.888889|component2:1.277778 and residual 0.000000; query probe 1 returns component1 0.888889 exact (bad matrix, zero diagonal, bad rhs, bad iterations, bad probe refused; query before configure refused). Status reports the solution/residual or empty. Config carries matrix=/rhs=/iterations=/result=/residual= entries, query history carries query=probeP:componentI:value entries.
 * Journaled
 * (`gauss-seidel-configured` / `gauss-seidel-queried` / `gauss-seidel-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts gauss-seidel list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `GaussSeidelRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface GaussSeidelSpec {
  name?: string;
  op: "configure" | "query" | "status";
  matrix?: number[][];
  rhs?: number[];
  iterations?: number;
  probe?: number;
}
export interface GaussSeidelResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function gaussSeidel(
  spec: GaussSeidelSpec,
): GaussSeidelResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `gaussSeidel spec ${JSON.stringify(spec)} is invalid — write gaussSeidel({ op: "configure", matrix: [[5, 2], [1, 4]], rhs: [7, 6], iterations: 25 })`,
    );
  }
  return trapAndRefreshBoundLocals("gaussSeidel", withTrapSite(toJsonValue(spec, "gaussSeidel arg"), captureTrapSite())) as GaussSeidelResult;
}


// ------------------------------------------------------- lasso-regression
/**
 * LassoRegression trap (PM sequence 2026-12-24j slice 7):
 * durable named configure/query/status, exact L1 coordinate-descent fit over configured samples+targets+lambda+iterations (sparse coefficients journaled, coefficients exact, bad samples/targets/lambda/iterations refused named) so an agent selects which signals matter reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `lassoRegression({name?, op, samples?, targets?, lambda?, iterations?, probe?})` with op
 * "configure" | "query" | "status". Configure samples 1,0/0,1/1,1/2,1, targets 3,1,4,7, lambda 1, iterations 50 journaling coefficients coefficient1:2.833333|coefficient2:0.000000 and nonzero 1; query probe 1 returns coefficient1 2.833333 exact (bad samples, bad targets, bad lambda, bad iterations, bad probe refused; query before configure refused). Status reports the coefficients/nonzero or empty. Config carries samples=/targets=/lambda=/iterations=/result=/nonzero= entries, query history carries query=probeP:coefficientI:value entries.
 * Journaled
 * (`lasso-regression-configured` / `lasso-regression-queried` / `lasso-regression-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts lasso-regression list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `LassoRegressionRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface LassoRegressionSpec {
  name?: string;
  op: "configure" | "query" | "status";
  samples?: number[][];
  targets?: number[];
  lambda?: number;
  iterations?: number;
  probe?: number;
}
export interface LassoRegressionResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function lassoRegression(
  spec: LassoRegressionSpec,
): LassoRegressionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `lassoRegression spec ${JSON.stringify(spec)} is invalid — write lassoRegression({ op: "configure", samples: [[1, 0], [0, 1], [1, 1], [2, 1]], targets: [3, 1, 4, 7], lambda: 1, iterations: 50 })`,
    );
  }
  return trapAndRefreshBoundLocals("lassoRegression", withTrapSite(toJsonValue(spec, "lassoRegression arg"), captureTrapSite())) as LassoRegressionResult;
}


// ------------------------------------------------------- qr-decomposition
/**
 * QrDecomposition trap (PM sequence 2026-12-24k slice 1):
 * durable named configure/query/status, exact Gram-Schmidt QR decomposition over configured matrix (orthonormal Q journaled, Q entries exact, bad/dependent matrix refused named) so an agent orthogonalizes signal/context vectors reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `qrDecomposition({name?, op, matrix?, probe?})` with op
 * "configure" | "query" | "status". Configure matrix 1,1/1,-1/0,2 journaling Q q11:0.707107|q12:0.408248|q21:0.707107|q22:-0.408248|q31:0.000000|q32:0.816497 and rDiagonal 1.414214,2.449490; query probe 1 returns q11 0.707107 exact (bad matrix, dependent columns, bad probe refused; query before configure refused). Status reports the Q entries/rDiagonal or empty. Config carries matrix=/result=/rDiagonal= entries, query history carries query=probeP:qIJ:value entries.
 * Journaled
 * (`qr-decomposition-configured` / `qr-decomposition-queried` / `qr-decomposition-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts qr-decomposition list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `QrDecompositionRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface QrDecompositionSpec {
  name?: string;
  op: "configure" | "query" | "status";
  matrix?: number[][];
  probe?: number;
}
export interface QrDecompositionResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function qrDecomposition(
  spec: QrDecompositionSpec,
): QrDecompositionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `qrDecomposition spec ${JSON.stringify(spec)} is invalid — write qrDecomposition({ op: "configure", matrix: [[1, 1], [1, -1], [0, 2]] })`,
    );
  }
  return trapAndRefreshBoundLocals("qrDecomposition", withTrapSite(toJsonValue(spec, "qrDecomposition arg"), captureTrapSite())) as QrDecompositionResult;
}


// ------------------------------------------------------- gradient-boosting
/**
 * GradientBoosting trap (PM sequence 2026-12-24k slice 2):
 * durable named configure/query/status, exact residual stump boosting over configured samples+targets+rounds+learningRate (predictions journaled, predictions exact, bad samples/targets/rounds/learningRate refused named) so an agent fits error corrections reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `gradientBoosting({name?, op, samples?, targets?, rounds?, learningRate?, probe?})` with op
 * "configure" | "query" | "status". Configure samples 0/1/2/3, targets 0,1,1,2, rounds 3, learningRate 0.5 journaling predictions prediction1:0.291667|prediction2:0.958333|prediction3:0.958333|prediction4:1.791667 and residualSse 0.131944; query probe 1 returns prediction1 0.291667 exact (bad samples, bad targets, bad rounds, bad learningRate, bad probe refused; query before configure refused). Status reports the predictions/residualSse or empty. Config carries samples=/targets=/rounds=/learningRate=/result=/residualSse= entries, query history carries query=probeP:predictionI:value entries.
 * Journaled
 * (`gradient-boosting-configured` / `gradient-boosting-queried` / `gradient-boosting-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts gradient-boosting list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `GradientBoostingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface GradientBoostingSpec {
  name?: string;
  op: "configure" | "query" | "status";
  samples?: number[][];
  targets?: number[];
  rounds?: number;
  learningRate?: number;
  probe?: number;
}
export interface GradientBoostingResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function gradientBoosting(
  spec: GradientBoostingSpec,
): GradientBoostingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `gradientBoosting spec ${JSON.stringify(spec)} is invalid — write gradientBoosting({ op: "configure", samples: [[0], [1], [2], [3]], targets: [0, 1, 1, 2], rounds: 3, learningRate: 0.5 })`,
    );
  }
  return trapAndRefreshBoundLocals("gradientBoosting", withTrapSite(toJsonValue(spec, "gradientBoosting arg"), captureTrapSite())) as GradientBoostingResult;
}


// ------------------------------------------------------- adam-optimizer
/**
 * AdamOptimizer trap (PM sequence 2026-12-24k slice 3):
 * durable named configure/query/status, exact Adam descent over configured initial+target+learningRate+iterations (parameters journaled, parameters exact, bad initial/target/learningRate/iterations refused named) so an agent tunes parameters deterministically with journaled loss, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `adamOptimizer({name?, op, initial?, target?, learningRate?, iterations?, probe?})` with op
 * "configure" | "query" | "status". Configure initial 0,0, target 1,-2, learningRate 0.1, iterations 50 journaling parameters parameter1:1.004818|parameter2:-2.075764 and loss 0.005763; query probe 1 returns parameter1 1.004818 exact (bad initial, bad target, bad learningRate, bad iterations, bad probe refused; query before configure refused). Status reports the parameters/loss or empty. Config carries initial=/target=/learningRate=/iterations=/result=/loss= entries, query history carries query=probeP:parameterI:value entries.
 * Journaled
 * (`adam-optimizer-configured` / `adam-optimizer-queried` / `adam-optimizer-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts adam-optimizer list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `AdamOptimizerRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface AdamOptimizerSpec {
  name?: string;
  op: "configure" | "query" | "status";
  initial?: number[];
  target?: number[];
  learningRate?: number;
  iterations?: number;
  probe?: number;
}
export interface AdamOptimizerResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function adamOptimizer(
  spec: AdamOptimizerSpec,
): AdamOptimizerResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `adamOptimizer spec ${JSON.stringify(spec)} is invalid — write adamOptimizer({ op: "configure", initial: [0, 0], target: [1, -2], learningRate: 0.1, iterations: 50 })`,
    );
  }
  return trapAndRefreshBoundLocals("adamOptimizer", withTrapSite(toJsonValue(spec, "adamOptimizer arg"), captureTrapSite())) as AdamOptimizerResult;
}


// ------------------------------------------------------- mutual-information
/**
 * MutualInformation trap (PM sequence 2026-12-24k slice 4):
 * durable named configure/query/status, exact mutual information over configured joint distribution (entropies journaled, mutual information exact, bad joint refused named) so an agent measures signal dependence reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `mutualInformation({name?, op, joint?, probe?})` with op
 * "configure" | "query" | "status". Configure joint 0.4,0.1/0.1,0.4 journaling mutualInformation:0.278072|entropyX:1.000000|entropyY:1.000000 and conditionalEntropy 0.721928; query probe 1 returns mutualInformation 0.278072 exact (bad joint, bad probe refused; query before configure refused). Status reports the measures/conditionalEntropy or empty. Config carries joint=/result=/conditionalEntropy= entries, query history carries query=probeP:measure:value entries.
 * Journaled
 * (`mutual-information-configured` / `mutual-information-queried` / `mutual-information-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts mutual-information list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `MutualInformationRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface MutualInformationSpec {
  name?: string;
  op: "configure" | "query" | "status";
  joint?: number[][];
  probe?: number;
}
export interface MutualInformationResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function mutualInformation(
  spec: MutualInformationSpec,
): MutualInformationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `mutualInformation spec ${JSON.stringify(spec)} is invalid — write mutualInformation({ op: "configure", joint: [[0.4, 0.1], [0.1, 0.4]] })`,
    );
  }
  return trapAndRefreshBoundLocals("mutualInformation", withTrapSite(toJsonValue(spec, "mutualInformation arg"), captureTrapSite())) as MutualInformationResult;
}


// ------------------------------------------------------- pollard-rho
/**
 * PollardRho trap (PM sequence 2026-12-24k slice 5):
 * durable named configure/query/status, exact Pollard-rho factorization over configured composite number (factors journaled, factors exact, bad/prime number refused named) so an agent factors counts/keys reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `pollardRho({name?, op, number?, probe?})` with op
 * "configure" | "query" | "status". Configure number 10403 journaling factors factor1:101|factor2:103 and factorCount 2; query probe 1 returns factor1 101 exact (bad number, prime number, bad probe refused; query before configure refused). Status reports the factors/factorCount or empty. Config carries number=/result=/factorCount= entries, query history carries query=probeP:factorI:value entries.
 * Journaled
 * (`pollard-rho-configured` / `pollard-rho-queried` / `pollard-rho-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts pollard-rho list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `PollardRhoRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface PollardRhoSpec {
  name?: string;
  op: "configure" | "query" | "status";
  number?: number;
  probe?: number;
}
export interface PollardRhoResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function pollardRho(
  spec: PollardRhoSpec,
): PollardRhoResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `pollardRho spec ${JSON.stringify(spec)} is invalid — write pollardRho({ op: "configure", number: 10403 })`,
    );
  }
  return trapAndRefreshBoundLocals("pollardRho", withTrapSite(toJsonValue(spec, "pollardRho arg"), captureTrapSite())) as PollardRhoResult;
}


// ------------------------------------------------------- delaunay-triangulation
/**
 * DelaunayTriangulation trap (PM sequence 2026-12-24k slice 6):
 * durable named configure/query/status, exact Bowyer-Watson Delaunay triangulation over configured points (triangles journaled, triangle areas exact, duplicate/collinear/bad points refused named) so an agent meshes spatial layouts reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `delaunayTriangulation({name?, op, points?, probe?})` with op
 * "configure" | "query" | "status". Configure points 0,0/2,0/2,2/0,2/1,1 journaling triangles triangle0-1-4:1.000000|triangle0-3-4:1.000000|triangle1-2-4:1.000000|triangle2-3-4:1.000000 and triangles 4; query probe 1 returns triangle0-1-4 area 1.000000 exact (duplicate/bad points, collinear points, bad probe refused; query before configure refused). Status reports the triangles/count or empty. Config carries points=/result=/triangles= entries, query history carries query=probeP:triangleI-J-K:value entries.
 * Journaled
 * (`delaunay-triangulation-configured` / `delaunay-triangulation-queried` / `delaunay-triangulation-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts delaunay-triangulation list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `DelaunayTriangulationRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface DelaunayTriangulationSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  probe?: number;
}
export interface DelaunayTriangulationResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function delaunayTriangulation(
  spec: DelaunayTriangulationSpec,
): DelaunayTriangulationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `delaunayTriangulation spec ${JSON.stringify(spec)} is invalid — write delaunayTriangulation({ op: "configure", points: [[0, 0], [2, 0], [2, 2], [0, 2], [1, 1]] })`,
    );
  }
  return trapAndRefreshBoundLocals("delaunayTriangulation", withTrapSite(toJsonValue(spec, "delaunayTriangulation arg"), captureTrapSite())) as DelaunayTriangulationResult;
}


// ------------------------------------------------------- baby-step-giant-step
/**
 * BabyStepGiantStep trap (PM sequence 2026-12-24k slice 7):
 * durable named configure/query/status, exact baby-step giant-step discrete logarithm over configured base+target+modulus (exponent journaled, exponent exact, bad base/target/modulus refused named) so an agent recovers exponents reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `babyStepGiantStep({name?, op, base?, target?, modulus?, probe?})` with op
 * "configure" | "query" | "status". Configure base 4, target 20, modulus 101 journaling exponent:13|verified:20 and steps 11; query probe 1 returns exponent 13 exact (bad base, bad target, bad modulus, unsolvable target, bad probe refused; query before configure refused). Status reports the exponent/steps or empty. Config carries base=/target=/modulus=/result=/steps= entries, query history carries query=probeP:measure:value entries.
 * Journaled
 * (`baby-step-giant-step-configured` / `baby-step-giant-step-queried` / `baby-step-giant-step-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts baby-step-giant-step list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `BabyStepGiantStepRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BabyStepGiantStepSpec {
  name?: string;
  op: "configure" | "query" | "status";
  base?: number;
  target?: number;
  modulus?: number;
  probe?: number;
}
export interface BabyStepGiantStepResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function babyStepGiantStep(
  spec: BabyStepGiantStepSpec,
): BabyStepGiantStepResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `babyStepGiantStep spec ${JSON.stringify(spec)} is invalid — write babyStepGiantStep({ op: "configure", base: 4, target: 20, modulus: 101 })`,
    );
  }
  return trapAndRefreshBoundLocals("babyStepGiantStep", withTrapSite(toJsonValue(spec, "babyStepGiantStep arg"), captureTrapSite())) as BabyStepGiantStepResult;
}


// ------------------------------------------------------- dpll-sat-solver
/**
 * DpllSatSolver trap (PM sequence 2026-12-24l slice 1):
 * durable named configure/query/status, exact DPLL satisfiability over configured clauses (assignment journaled, assignment exact, bad/unsatisfiable clauses refused named) so an agent checks plan/logic consistency exactly with a journaled assignment, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `dpllSatSolver({name?, op, clauses?, probe?})` with op
 * "configure" | "query" | "status". Configure clauses 2,1/-2,-1/-1,3/1 journaling assignment variable1:1|variable2:0|variable3:1 and satisfiedClauses 4; query probe 1 returns variable1 1 exact (bad clauses, unsatisfiable clauses, bad probe refused; query before configure refused). Status reports the assignment/satisfiedClauses or empty. Config carries clauses=/result=/satisfiedClauses= entries, query history carries query=probeP:variableI:value entries.
 * Journaled
 * (`dpll-sat-solver-configured` / `dpll-sat-solver-queried` / `dpll-sat-solver-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts dpll-sat-solver list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `DpllSatSolverRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface DpllSatSolverSpec {
  name?: string;
  op: "configure" | "query" | "status";
  clauses?: number[][];
  probe?: number;
}
export interface DpllSatSolverResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function dpllSatSolver(
  spec: DpllSatSolverSpec,
): DpllSatSolverResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `dpllSatSolver spec ${JSON.stringify(spec)} is invalid — write dpllSatSolver({ op: "configure", clauses: [[2, 1], [-2, -1], [-1, 3], [1]] })`,
    );
  }
  return trapAndRefreshBoundLocals("dpllSatSolver", withTrapSite(toJsonValue(spec, "dpllSatSolver arg"), captureTrapSite())) as DpllSatSolverResult;
}


// ------------------------------------------------------- newton-raphson
/**
 * NewtonRaphson trap (PM sequence 2026-12-24l slice 2):
 * durable named configure/query/status, exact Newton-Raphson root over configured coefficients+initial+iterations (root journaled, root exact, bad coefficients/initial/iterations refused named) so an agent solves nonlinear equations reproducibly with journaled residual, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `newtonRaphson({name?, op, coefficients?, initial?, iterations?, probe?})` with op
 * "configure" | "query" | "status". Configure coefficients -2,0,1, initial 1, iterations 3 journaling root:1.414216|derivative:2.828431 and residual 0.000006; query probe 1 returns root 1.414216 exact (bad coefficients, bad initial, vanishing derivative, bad iterations, bad probe refused; query before configure refused). Status reports the root/residual or empty. Config carries coefficients=/initial=/iterations=/result=/residual= entries, query history carries query=probeP:measure:value entries.
 * Journaled
 * (`newton-raphson-configured` / `newton-raphson-queried` / `newton-raphson-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts newton-raphson list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `NewtonRaphsonRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface NewtonRaphsonSpec {
  name?: string;
  op: "configure" | "query" | "status";
  coefficients?: number[];
  initial?: number;
  iterations?: number;
  probe?: number;
}
export interface NewtonRaphsonResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function newtonRaphson(
  spec: NewtonRaphsonSpec,
): NewtonRaphsonResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `newtonRaphson spec ${JSON.stringify(spec)} is invalid — write newtonRaphson({ op: "configure", coefficients: [-2, 0, 1], initial: 1, iterations: 3 })`,
    );
  }
  return trapAndRefreshBoundLocals("newtonRaphson", withTrapSite(toJsonValue(spec, "newtonRaphson arg"), captureTrapSite())) as NewtonRaphsonResult;
}


// ------------------------------------------------------- shapley-value
/**
 * ShapleyValue trap (PM sequence 2026-12-24l slice 3):
 * durable named configure/query/status, exact Shapley values over configured weights for the quadratic cooperative game (player values journaled, values exact, bad weights refused named) so an agent attributes credit fairly among cooperating agents/tools, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `shapleyValue({name?, op, weights?, probe?})` with op
 * "configure" | "query" | "status". Configure weights 1,2,3 journaling player values player1:6.000000|player2:12.000000|player3:18.000000 and totalValue 36.000000; query probe 1 returns player1 6.000000 exact (bad weights, bad probe refused; query before configure refused). Status reports the player values/totalValue or empty. Config carries weights=/result=/totalValue= entries, query history carries query=probeP:playerI:value entries.
 * Journaled
 * (`shapley-value-configured` / `shapley-value-queried` / `shapley-value-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts shapley-value list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ShapleyValueRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ShapleyValueSpec {
  name?: string;
  op: "configure" | "query" | "status";
  weights?: number[];
  probe?: number;
}
export interface ShapleyValueResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function shapleyValue(
  spec: ShapleyValueSpec,
): ShapleyValueResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `shapleyValue spec ${JSON.stringify(spec)} is invalid — write shapleyValue({ op: "configure", weights: [1, 2, 3] })`,
    );
  }
  return trapAndRefreshBoundLocals("shapleyValue", withTrapSite(toJsonValue(spec, "shapleyValue arg"), captureTrapSite())) as ShapleyValueResult;
}


// ------------------------------------------------------- critical-path-method
/**
 * CriticalPathMethod trap (PM sequence 2026-12-24l slice 4):
 * durable named configure/query/status, exact critical-path earliest finishes over configured durations+dependencies (finishes journaled, finishes exact, bad durations/dependencies refused named) so an agent finds the schedule bottleneck chain in a task graph, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `criticalPathMethod({name?, op, durations?, dependencies?, probe?})` with op
 * "configure" | "query" | "status". Configure durations 3,2,4,1, dependencies -/0/0/1,2 journaling finishes finish1:3.000000|finish2:5.000000|finish3:7.000000|finish4:8.000000 and criticalPath 0,2,3; query probe 1 returns finish1 3.000000 exact (bad durations, bad dependencies, bad probe refused; query before configure refused). Status reports the finishes/criticalPath or empty. Config carries durations=/dependencies=/result=/criticalPath= entries, query history carries query=probeP:finishI:value entries.
 * Journaled
 * (`critical-path-method-configured` / `critical-path-method-queried` / `critical-path-method-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts critical-path-method list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `CriticalPathMethodRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface CriticalPathMethodSpec {
  name?: string;
  op: "configure" | "query" | "status";
  durations?: number[];
  dependencies?: number[][];
  probe?: number;
}
export interface CriticalPathMethodResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function criticalPathMethod(
  spec: CriticalPathMethodSpec,
): CriticalPathMethodResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `criticalPathMethod spec ${JSON.stringify(spec)} is invalid — write criticalPathMethod({ op: "configure", durations: [3, 2, 4, 1], dependencies: [[], [0], [0], [1, 2]] })`,
    );
  }
  return trapAndRefreshBoundLocals("criticalPathMethod", withTrapSite(toJsonValue(spec, "criticalPathMethod arg"), captureTrapSite())) as CriticalPathMethodResult;
}


// ------------------------------------------------------- bin-packing
/**
 * BinPacking trap (PM sequence 2026-12-24l slice 5):
 * durable named configure/query/status, exact first-fit-decreasing bin packing over configured items+capacity (bins journaled, bins exact, bad items/capacity refused named) so an agent packs tasks/context chunks into workers reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `binPacking({name?, op, items?, capacity?, probe?})` with op
 * "configure" | "query" | "status". Configure items 6,5,4,3,2, capacity 10 journaling bins bin1:6,4|bin2:5,3,2 and bins 2; query probe 1 returns bin1 6,4 exact (bad items, bad capacity, bad probe refused; query before configure refused). Status reports the bins/count or empty. Config carries items=/capacity=/result=/bins= entries, query history carries query=probeP:binI:value entries.
 * Journaled
 * (`bin-packing-configured` / `bin-packing-queried` / `bin-packing-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts bin-packing list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `BinPackingRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface BinPackingSpec {
  name?: string;
  op: "configure" | "query" | "status";
  items?: number[];
  capacity?: number;
  probe?: number;
}
export interface BinPackingResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function binPacking(
  spec: BinPackingSpec,
): BinPackingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `binPacking spec ${JSON.stringify(spec)} is invalid — write binPacking({ op: "configure", items: [6, 5, 4, 3, 2], capacity: 10 })`,
    );
  }
  return trapAndRefreshBoundLocals("binPacking", withTrapSite(toJsonValue(spec, "binPacking arg"), captureTrapSite())) as BinPackingResult;
}


// ------------------------------------------------------- conformal-prediction
/**
 * ConformalPrediction trap (PM sequence 2026-12-24l slice 6):
 * durable named configure/query/status, exact split-conformal interval over configured calibrationScores+alpha+prediction (interval journaled, interval exact, bad calibrationScores/alpha/prediction refused named) so an agent reports prediction intervals with finite-sample coverage, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `conformalPrediction({name?, op, calibrationScores?, alpha?, prediction?, probe?})` with op
 * "configure" | "query" | "status". Configure calibrationScores 0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9, alpha 0.2, prediction 10 journaling quantile:0.800000|lower:9.200000|upper:10.800000 and rank 8; query probe 1 returns quantile 0.800000 exact (bad calibrationScores, bad alpha, bad prediction, bad probe refused; query before configure refused). Status reports the interval/rank or empty. Config carries calibrationScores=/alpha=/prediction=/result=/rank= entries, query history carries query=probeP:measure:value entries.
 * Journaled
 * (`conformal-prediction-configured` / `conformal-prediction-queried` / `conformal-prediction-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts conformal-prediction list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ConformalPredictionRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ConformalPredictionSpec {
  name?: string;
  op: "configure" | "query" | "status";
  calibrationScores?: number[];
  alpha?: number;
  prediction?: number;
  probe?: number;
}
export interface ConformalPredictionResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function conformalPrediction(
  spec: ConformalPredictionSpec,
): ConformalPredictionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `conformalPrediction spec ${JSON.stringify(spec)} is invalid — write conformalPrediction({ op: "configure", calibrationScores: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9], alpha: 0.2, prediction: 10 })`,
    );
  }
  return trapAndRefreshBoundLocals("conformalPrediction", withTrapSite(toJsonValue(spec, "conformalPrediction arg"), captureTrapSite())) as ConformalPredictionResult;
}


// ------------------------------------------------------- reciprocal-rank-fusion
/**
 * ReciprocalRankFusion trap (PM sequence 2026-12-24l slice 7):
 * durable named configure/query/status, exact reciprocal rank fusion over configured rankings+constant (document scores journaled, scores exact, bad rankings/constant refused named) so an agent merges ranked retrieval/tool results reproducibly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `reciprocalRankFusion({name?, op, rankings?, constant?, probe?})` with op
 * "configure" | "query" | "status". Configure rankings 1,2,3/1,3,2/2,1,3, constant 60 journaling scores doc1:0.048916|doc2:0.048395|doc3:0.047875 and documents 3; query probe 1 returns doc1 0.048916 exact (bad rankings, bad constant, bad probe refused; query before configure refused). Status reports the scores/documents or empty. Config carries rankings=/constant=/result=/documents= entries, query history carries query=probeP:docI:value entries.
 * Journaled
 * (`reciprocal-rank-fusion-configured` / `reciprocal-rank-fusion-queried` / `reciprocal-rank-fusion-status`), exact across SIGKILL
 * replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable outside
 * the run: `agentts reciprocal-rank-fusion list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named
 * name/field, unknown fields, and direct-trap garbage
 * refuse named `ReciprocalRankFusionRefusal`, nothing
 * journaled.
 * Host-owned: mock included, identical.
 */
export interface ReciprocalRankFusionSpec {
  name?: string;
  op: "configure" | "query" | "status";
  rankings?: number[][];
  constant?: number;
  probe?: number;
}
export interface ReciprocalRankFusionResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function reciprocalRankFusion(
  spec: ReciprocalRankFusionSpec,
): ReciprocalRankFusionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `reciprocalRankFusion spec ${JSON.stringify(spec)} is invalid — write reciprocalRankFusion({ op: "configure", rankings: [[1, 2, 3], [1, 3, 2], [2, 1, 3]], constant: 60 })`,
    );
  }
  return trapAndRefreshBoundLocals("reciprocalRankFusion", withTrapSite(toJsonValue(spec, "reciprocalRankFusion arg"), captureTrapSite())) as ReciprocalRankFusionResult;
}


// ------------------------------------------------------- isotonic-regression
/**
 * IsotonicRegression trap (PM sequence 2026-12-24m slice 1): durable
 * named configure/query/status, exact pool-adjacent-violators isotonic
 * fit over configured values+weights (fitted values journaled, fitted
 * values exact, bad values/weights refused named) so an agent
 * calibrates monotone scores reproducibly, reconfigure /
 * query-before-configure refused named, host-owned and journaled.
 * `isotonicRegression({name?, op, values?, weights?, probe?})` with op
 * "configure" | "query" | "status". Configure values 1,3,2,5,4, weights
 * 1,1,1,1,1 journaling fitted values
 * fit1:1.000000|fit2:2.500000|fit3:2.500000|fit4:4.500000|fit5:4.500000
 * and blocks 3; query probe 2 returns fit2 2.500000 exact (bad values,
 * bad weights, bad probe refused; query before configure refused).
 * Status reports the fitted values/blocks or empty. Config carries
 * values=/weights=/result=/blocks= entries, query history carries
 * query=probeP:fitI:value entries. Journaled
 * (`isotonic-regression-configured` / `isotonic-regression-queried` /
 * `isotonic-regression-status`), exact across SIGKILL replay, which
 * returns the stored result exactly once per call. Result: `{name, op,
 * status, key, value, items, total, count, changed, config,
 * computations}`. Queryable outside the run: `agentts
 * isotonic-regression list <runId> [--name NAME] [--json]`. Bad
 * op/fields, the named refusals above, fields on the wrong op,
 * secret-named name/field, unknown fields, and direct-trap garbage
 * refuse named `IsotonicRegressionRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface IsotonicRegressionSpec {
  name?: string;
  op: "configure" | "query" | "status";
  values?: number[];
  weights?: number[];
  probe?: number;
}
export interface IsotonicRegressionResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function isotonicRegression(
  spec: IsotonicRegressionSpec,
): IsotonicRegressionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `isotonicRegression spec ${JSON.stringify(spec)} is invalid — write isotonicRegression({ op: "configure", values: [1, 3, 2, 5, 4], weights: [1, 1, 1, 1, 1] })`,
    );
  }
  return trapAndRefreshBoundLocals("isotonicRegression", withTrapSite(toJsonValue(spec, "isotonicRegression arg"), captureTrapSite())) as IsotonicRegressionResult;
}


// ------------------------------------------------------- nash-equilibrium
/**
 * NashEquilibrium trap (PM sequence 2026-12-24m slice 2): durable named
 * configure/query/status, exact mixed-strategy Nash equilibrium over
 * configured rowPayoffs+colPayoffs (strategies/payoffs journaled,
 * equilibrium exact, bad rowPayoffs/colPayoffs and no interior
 * equilibrium refused named) so an agent resolves competing-agent
 * incentives exactly, reconfigure / query-before-configure refused
 * named, host-owned and journaled. `nashEquilibrium({name?, op,
 * rowPayoffs?, colPayoffs?, probe?})` with op "configure" | "query" |
 * "status". Configure rowPayoffs 3,0/0,2, colPayoffs 2,0/0,3 journaling
 * row:0.600000|col:0.400000|rowPayoff:1.200000|colPayoff:1.200000 and
 * game 2x2; query probe 1 returns row 0.600000 exact (bad rowPayoffs,
 * bad colPayoffs, no interior equilibrium, bad probe refused; query
 * before configure refused). Status reports the equilibrium/game or
 * empty. Config carries rowPayoffs=/colPayoffs=/result=/game= entries,
 * query history carries query=probeP:label:value entries. Journaled
 * (`nash-equilibrium-configured` / `nash-equilibrium-queried` /
 * `nash-equilibrium-status`), exact across SIGKILL replay, which
 * returns the stored result exactly once per call. Result: `{name, op,
 * status, key, value, items, total, count, changed, config,
 * computations}`. Queryable outside the run: `agentts nash-equilibrium
 * list <runId> [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse named
 * `NashEquilibriumRefusal`, nothing journaled. Host-owned: mock
 * included, identical.
 */
export interface NashEquilibriumSpec {
  name?: string;
  op: "configure" | "query" | "status";
  rowPayoffs?: number[][];
  colPayoffs?: number[][];
  probe?: number;
}
export interface NashEquilibriumResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function nashEquilibrium(
  spec: NashEquilibriumSpec,
): NashEquilibriumResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `nashEquilibrium spec ${JSON.stringify(spec)} is invalid — write nashEquilibrium({ op: "configure", rowPayoffs: [[3, 0], [0, 2]], colPayoffs: [[2, 0], [0, 3]] })`,
    );
  }
  return trapAndRefreshBoundLocals("nashEquilibrium", withTrapSite(toJsonValue(spec, "nashEquilibrium arg"), captureTrapSite())) as NashEquilibriumResult;
}


// ------------------------------------------------------- kaplan-meier
/**
 * KaplanMeier trap (PM sequence 2026-12-24m slice 3): durable named
 * configure/query/status, exact Kaplan-Meier survival estimate over
 * configured durations+events (survival steps journaled, survival
 * exact, bad durations/events refused named) so an agent estimates
 * time-to-failure with censoring handled exactly, reconfigure /
 * query-before-configure refused named, host-owned and journaled.
 * `kaplanMeier({name?, op, durations?, events?, probe?})` with op
 * "configure" | "query" | "status". Configure durations 1,2,3,4,5,
 * events 1,1,0,1,1 journaling survival
 * time1:0.800000|time2:0.600000|time4:0.300000|time5:0.000000 and
 * subjects 5; query probe 1 returns time1 0.800000 exact (bad
 * durations, bad events, bad probe refused; query before configure
 * refused). Status reports the survival/subjects or empty. Config
 * carries durations=/events=/result=/subjects= entries, query history
 * carries query=probeP:timeT:value entries. Journaled
 * (`kaplan-meier-configured` / `kaplan-meier-queried` /
 * `kaplan-meier-status`), exact across SIGKILL replay, which returns
 * the stored result exactly once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts kaplan-meier list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `KaplanMeierRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface KaplanMeierSpec {
  name?: string;
  op: "configure" | "query" | "status";
  durations?: number[];
  events?: number[];
  probe?: number;
}
export interface KaplanMeierResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function kaplanMeier(
  spec: KaplanMeierSpec,
): KaplanMeierResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `kaplanMeier spec ${JSON.stringify(spec)} is invalid — write kaplanMeier({ op: "configure", durations: [1, 2, 3, 4, 5], events: [1, 1, 0, 1, 1] })`,
    );
  }
  return trapAndRefreshBoundLocals("kaplanMeier", withTrapSite(toJsonValue(spec, "kaplanMeier arg"), captureTrapSite())) as KaplanMeierResult;
}


// ------------------------------------------------------- cubic-spline
/**
 * CubicSpline trap (PM sequence 2026-12-24m slice 4): durable named
 * configure/query/status, exact natural cubic spline interpolation over
 * configured xs+ys+points (interpolated values journaled, values exact,
 * bad xs/ys/points refused named) so an agent interpolates smooth
 * curves reproducibly, reconfigure / query-before-configure refused
 * named, host-owned and journaled. `cubicSpline({name?, op, xs?, ys?,
 * points?, probe?})` with op "configure" | "query" | "status".
 * Configure xs 0,1,2,3, ys 0,1,0,1, points 0.5,1.5,2.5 journaling
 * values point1:0.750000|point2:0.500000|point3:0.250000 and knots 4;
 * query probe 1 returns point1 0.750000 exact (bad xs, bad ys, bad
 * points, bad probe refused; query before configure refused). Status
 * reports the values/knots or empty. Config carries
 * xs=/ys=/points=/result=/knots= entries, query history carries
 * query=probeP:pointI:value entries. Journaled
 * (`cubic-spline-configured` / `cubic-spline-queried` /
 * `cubic-spline-status`), exact across SIGKILL replay, which returns
 * the stored result exactly once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts cubic-spline list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `CubicSplineRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface CubicSplineSpec {
  name?: string;
  op: "configure" | "query" | "status";
  xs?: number[];
  ys?: number[];
  points?: number[];
  probe?: number;
}
export interface CubicSplineResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function cubicSpline(
  spec: CubicSplineSpec,
): CubicSplineResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `cubicSpline spec ${JSON.stringify(spec)} is invalid — write cubicSpline({ op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0, 1], points: [0.5, 1.5, 2.5] })`,
    );
  }
  return trapAndRefreshBoundLocals("cubicSpline", withTrapSite(toJsonValue(spec, "cubicSpline arg"), captureTrapSite())) as CubicSplineResult;
}


// ------------------------------------------------------- halton-sequence
/**
 * HaltonSequence trap (PM sequence 2026-12-24m slice 5): durable named
 * configure/query/status, exact Halton low-discrepancy points over
 * configured bases+count (points journaled, points exact, bad
 * bases/count refused named) so an agent explores parameter space
 * evenly and reproducibly, reconfigure / query-before-configure refused
 * named, host-owned and journaled. `haltonSequence({name?, op, bases?,
 * count?, probe?})` with op "configure" | "query" | "status". Configure
 * bases 2,3, count 4 journaling points
 * pt1:0.500000,0.333333|pt2:0.250000,0.666667|pt3:0.750000,0.111111|pt4:0.125000,0.444444
 * and dimensions 2; query probe 1 returns pt1 0.500000 exact (bad
 * bases, bad count, bad probe refused; query before configure refused).
 * Status reports the points/dimensions or empty. Config carries
 * bases=/count=/result=/dimensions= entries, query history carries
 * query=probeP:ptI:value entries. Journaled
 * (`halton-sequence-configured` / `halton-sequence-queried` /
 * `halton-sequence-status`), exact across SIGKILL replay, which returns
 * the stored result exactly once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts halton-sequence list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named refusals above,
 * fields on the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `HaltonSequenceRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface HaltonSequenceSpec {
  name?: string;
  op: "configure" | "query" | "status";
  bases?: number[];
  count?: number;
  probe?: number;
}
export interface HaltonSequenceResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function haltonSequence(
  spec: HaltonSequenceSpec,
): HaltonSequenceResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `haltonSequence spec ${JSON.stringify(spec)} is invalid — write haltonSequence({ op: "configure", bases: [2, 3], count: 4 })`,
    );
  }
  return trapAndRefreshBoundLocals("haltonSequence", withTrapSite(toJsonValue(spec, "haltonSequence arg"), captureTrapSite())) as HaltonSequenceResult;
}


// ------------------------------------------------------- differential-evolution
/**
 * DifferentialEvolution trap (PM sequence 2026-12-24m slice 6): durable
 * named configure/query/status, exact seeded differential-evolution
 * optimization over configured bounds+coefficients+seed (best/objective
 * journaled, best exact, bad bounds/coefficients/seed refused named) so
 * an agent searches continuous spaces reproducibly, reconfigure /
 * query-before-configure refused named, host-owned and journaled.
 * `differentialEvolution({name?, op, bounds?, coefficients?, seed?,
 * probe?})` with op "configure" | "query" | "status". Configure bounds
 * 0,4, coefficients 1,-4,5, seed 42 journaling
 * best:2.000000|objective:1.000000 and evaluations 610; query probe 1
 * returns best 2.000000 exact (bad bounds, bad coefficients, bad seed,
 * bad probe refused; query before configure refused). Status reports
 * the best/evaluations or empty. Config carries
 * bounds=/coefficients=/seed=/result=/evaluations= entries, query
 * history carries query=probeP:label:value entries. Journaled
 * (`differential-evolution-configured` /
 * `differential-evolution-queried` / `differential-evolution-status`),
 * exact across SIGKILL replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total,
 * count, changed, config, computations}`. Queryable outside the run:
 * `agentts differential-evolution list <runId> [--name NAME] [--json]`.
 * Bad op/fields, the named refusals above, fields on the wrong op,
 * secret-named name/field, unknown fields, and direct-trap garbage
 * refuse named `DifferentialEvolutionRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface DifferentialEvolutionSpec {
  name?: string;
  op: "configure" | "query" | "status";
  bounds?: number[];
  coefficients?: number[];
  seed?: number;
  probe?: number;
}
export interface DifferentialEvolutionResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function differentialEvolution(
  spec: DifferentialEvolutionSpec,
): DifferentialEvolutionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `differentialEvolution spec ${JSON.stringify(spec)} is invalid — write differentialEvolution({ op: "configure", bounds: [0, 4], coefficients: [1, -4, 5], seed: 42 })`,
    );
  }
  return trapAndRefreshBoundLocals("differentialEvolution", withTrapSite(toJsonValue(spec, "differentialEvolution arg"), captureTrapSite())) as DifferentialEvolutionResult;
}


// ------------------------------------------------------- cusum-changepoint
/**
 * CusumChangepoint trap (PM sequence 2026-12-24m slice 7): durable
 * named configure/query/status, exact CUSUM changepoint detection over
 * configured series+target+drift+threshold (alarm journaled, alarm
 * exact, bad series/target/drift/threshold refused named) so an agent
 * detects regime shifts in metrics exactly, reconfigure /
 * query-before-configure refused named, host-owned and journaled.
 * `cusumChangepoint({name?, op, series?, target?, drift?, threshold?,
 * probe?})` with op "configure" | "query" | "status". Configure series
 * 0,0,0,2,2,2,2, target 0, drift 0.5, threshold 3 journaling
 * alarm:6.000000|plus:6.000000|minus:0.000000 and samples 7; query
 * probe 1 returns alarm 6.000000 exact (bad series, bad target, bad
 * drift, bad threshold, bad probe refused; query before configure
 * refused). Status reports the alarm/samples or empty. Config carries
 * series=/target=/drift=/threshold=/result=/samples= entries, query
 * history carries query=probeP:label:value entries. Journaled
 * (`cusum-changepoint-configured` / `cusum-changepoint-queried` /
 * `cusum-changepoint-status`), exact across SIGKILL replay, which
 * returns the stored result exactly once per call. Result: `{name, op,
 * status, key, value, items, total, count, changed, config,
 * computations}`. Queryable outside the run: `agentts cusum-changepoint
 * list <runId> [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse named
 * `CusumChangepointRefusal`, nothing journaled. Host-owned: mock
 * included, identical.
 */
export interface CusumChangepointSpec {
  name?: string;
  op: "configure" | "query" | "status";
  series?: number[];
  target?: number;
  drift?: number;
  threshold?: number;
  probe?: number;
}
export interface CusumChangepointResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function cusumChangepoint(
  spec: CusumChangepointSpec,
): CusumChangepointResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `cusumChangepoint spec ${JSON.stringify(spec)} is invalid — write cusumChangepoint({ op: "configure", series: [0, 0, 0, 2, 2, 2, 2], target: 0, drift: 0.5, threshold: 3 })`,
    );
  }
  return trapAndRefreshBoundLocals("cusumChangepoint", withTrapSite(toJsonValue(spec, "cusumChangepoint arg"), captureTrapSite())) as CusumChangepointResult;
}


// ------------------------------------------------------- cohens-kappa
/**
 * CohensKappa trap (PM sequence 2026-12-24n slice 1): durable named
 * configure/query/status, exact Cohen's kappa inter-rater agreement
 * over configured raterA+raterB+categories (kappa journaled, kappa
 * exact, bad raterA/raterB/categories refused named) so an agent
 * measures judge agreement beyond chance exactly, reconfigure /
 * query-before-configure refused named, host-owned and journaled.
 * `cohensKappa({name?, op, raterA?, raterB?, categories?, probe?})`
 * with op "configure" | "query" | "status". Configure raterA
 * 0,0,1,1,2,2,0,1, raterB 0,1,1,1,2,0,0,1, categories 3 journaling
 * kappa:0.609756|observed:0.750000|expected:0.359375 and pairs 8; query
 * probe 1 returns kappa 0.609756 exact (bad raterA, bad raterB, bad
 * categories, bad probe refused; query before configure refused).
 * Status reports the kappa/pairs or empty. Config carries
 * raterA/raterB/categories/result/pairs= entries, query history carries
 * query=probeP:label:value entries. Journaled
 * (`cohens-kappa-configured` / `cohens-kappa-queried` /
 * `cohens-kappa-status`), exact across SIGKILL replay, which returns
 * the stored result exactly once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts cohens-kappa list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `CohensKappaRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface CohensKappaSpec {
  name?: string;
  op: "configure" | "query" | "status";
  raterA?: number[];
  raterB?: number[];
  categories?: number;
  probe?: number;
}
export interface CohensKappaResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function cohensKappa(
  spec: CohensKappaSpec,
): CohensKappaResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `cohensKappa spec ${JSON.stringify(spec)} is invalid — write cohensKappa({ op: "configure", raterA: [0, 0, 1, 1, 2, 2, 0, 1], raterB: [0, 1, 1, 1, 2, 0, 0, 1], categories: 3 })`,
    );
  }
  return trapAndRefreshBoundLocals("cohensKappa", withTrapSite(toJsonValue(spec, "cohensKappa arg"), captureTrapSite())) as CohensKappaResult;
}


// ------------------------------------------------------- benjamini-hochberg
/**
 * BenjaminiHochberg trap (PM sequence 2026-12-24n slice 2): durable
 * named configure/query/status, exact Benjamini-Hochberg
 * false-discovery q-values over configured pValues+alpha (q-values
 * journaled, q-values exact, bad pValues/alpha refused named) so an
 * agent controls false discoveries across many eval comparisons
 * exactly, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `benjaminiHochberg({name?, op, pValues?,
 * alpha?, probe?})` with op "configure" | "query" | "status". Configure
 * pValues 0.01,0.04,0.03,0.005,0.2, alpha 0.05 journaling
 * q1:0.025000|q2:0.050000|q3:0.050000|q4:0.025000|q5:0.200000 and
 * rejected 4; query probe 1 returns q1 0.025000 exact (bad pValues, bad
 * alpha, bad probe refused; query before configure refused). Status
 * reports the q-values/rejected or empty. Config carries
 * pValues/alpha/result/rejected= entries, query history carries
 * query=probeP:label:value entries. Journaled
 * (`benjamini-hochberg-configured` / `benjamini-hochberg-queried` /
 * `benjamini-hochberg-status`), exact across SIGKILL replay, which
 * returns the stored result exactly once per call. Result: `{name, op,
 * status, key, value, items, total, count, changed, config,
 * computations}`. Queryable outside the run: `agentts
 * benjamini-hochberg list <runId> [--name NAME] [--json]`. Bad
 * op/fields, the named refusals above, fields on the wrong op,
 * secret-named name/field, unknown fields, and direct-trap garbage
 * refuse named `BenjaminiHochbergRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface BenjaminiHochbergSpec {
  name?: string;
  op: "configure" | "query" | "status";
  pValues?: number[];
  alpha?: number;
  probe?: number;
}
export interface BenjaminiHochbergResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function benjaminiHochberg(
  spec: BenjaminiHochbergSpec,
): BenjaminiHochbergResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `benjaminiHochberg spec ${JSON.stringify(spec)} is invalid — write benjaminiHochberg({ op: "configure", pValues: [0.01, 0.04, 0.03, 0.005, 0.2], alpha: 0.05 })`,
    );
  }
  return trapAndRefreshBoundLocals("benjaminiHochberg", withTrapSite(toJsonValue(spec, "benjaminiHochberg arg"), captureTrapSite())) as BenjaminiHochbergResult;
}


// ------------------------------------------------------- betweenness-centrality
/**
 * BetweennessCentrality trap (PM sequence 2026-12-24n slice 3): durable
 * named configure/query/status, exact Brandes betweenness centrality
 * over configured adjacency+directed (centralities journaled,
 * centralities exact, bad adjacency/directed refused named) so an agent
 * finds bottleneck nodes in a dependency or agent graph exactly,
 * reconfigure / query-before-configure refused named, host-owned and
 * journaled. `betweennessCentrality({name?, op, adjacency?, directed?,
 * probe?})` with op "configure" | "query" | "status". Configure the
 * 5-node path adjacency, directed 0 journaling
 * node0:0.000000|node1:3.000000|node2:4.000000|node3:3.000000|node4:0.000000
 * and nodes 5; query probe 1 returns node0 0.000000 exact (bad
 * adjacency, bad directed, bad probe refused; query before configure
 * refused). Status reports the centralities/nodes or empty. Config
 * carries adjacency/directed/result/nodes= entries, query history
 * carries query=probeP:label:value entries. Journaled
 * (`betweenness-centrality-configured` /
 * `betweenness-centrality-queried` / `betweenness-centrality-status`),
 * exact across SIGKILL replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total,
 * count, changed, config, computations}`. Queryable outside the run:
 * `agentts betweenness-centrality list <runId> [--name NAME] [--json]`.
 * Bad op/fields, the named refusals above, fields on the wrong op,
 * secret-named name/field, unknown fields, and direct-trap garbage
 * refuse named `BetweennessCentralityRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface BetweennessCentralitySpec {
  name?: string;
  op: "configure" | "query" | "status";
  adjacency?: number[][];
  directed?: number;
  probe?: number;
}
export interface BetweennessCentralityResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function betweennessCentrality(
  spec: BetweennessCentralitySpec,
): BetweennessCentralityResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `betweennessCentrality spec ${JSON.stringify(spec)} is invalid — write betweennessCentrality({ op: "configure", adjacency: [[0, 1, 0, 0, 0], [1, 0, 1, 0, 0], [0, 1, 0, 1, 0], [0, 0, 1, 0, 1], [0, 0, 0, 1, 0]], directed: 0 })`,
    );
  }
  return trapAndRefreshBoundLocals("betweennessCentrality", withTrapSite(toJsonValue(spec, "betweennessCentrality arg"), captureTrapSite())) as BetweennessCentralityResult;
}


// ------------------------------------------------------- gaussian-mixture
/**
 * GaussianMixture trap (PM sequence 2026-12-24n slice 4): durable named
 * configure/query/status, exact 1-D Gaussian-mixture EM over configured
 * values+means+iterations (component means/weights/variances journaled,
 * components exact, bad values/means/iterations refused named) so an
 * agent soft-clusters scores or latencies reproducibly, reconfigure /
 * query-before-configure refused named, host-owned and journaled.
 * `gaussianMixture({name?, op, values?, means?, iterations?, probe?})`
 * with op "configure" | "query" | "status". Configure values
 * -2,-1.8,-2.2,2,2.2,1.8, means -1,1, iterations 20 journaling
 * mean1:-2.000000|mean2:2.000000|weight1:0.500000|weight2:0.500000|variance1:0.026667|variance2:0.026667
 * and samples 6; query probe 1 returns mean1 -2.000000 exact (bad
 * values, bad means, bad iterations, bad probe refused; query before
 * configure refused). Status reports the components/samples or empty.
 * Config carries values/means/iterations/result/samples= entries, query
 * history carries query=probeP:label:value entries. Journaled
 * (`gaussian-mixture-configured` / `gaussian-mixture-queried` /
 * `gaussian-mixture-status`), exact across SIGKILL replay, which
 * returns the stored result exactly once per call. Result: `{name, op,
 * status, key, value, items, total, count, changed, config,
 * computations}`. Queryable outside the run: `agentts gaussian-mixture
 * list <runId> [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse named
 * `GaussianMixtureRefusal`, nothing journaled. Host-owned: mock
 * included, identical.
 */
export interface GaussianMixtureSpec {
  name?: string;
  op: "configure" | "query" | "status";
  values?: number[];
  means?: number[];
  iterations?: number;
  probe?: number;
}
export interface GaussianMixtureResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function gaussianMixture(
  spec: GaussianMixtureSpec,
): GaussianMixtureResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `gaussianMixture spec ${JSON.stringify(spec)} is invalid — write gaussianMixture({ op: "configure", values: [-2, -1.8, -2.2, 2, 2.2, 1.8], means: [-1, 1], iterations: 20 })`,
    );
  }
  return trapAndRefreshBoundLocals("gaussianMixture", withTrapSite(toJsonValue(spec, "gaussianMixture arg"), captureTrapSite())) as GaussianMixtureResult;
}


// ------------------------------------------------------- kendall-tau
/**
 * KendallTau trap (PM sequence 2026-12-24n slice 5): durable named
 * configure/query/status, exact Kendall tau-b rank correlation over
 * configured xs+ys (tau/concordant/discordant journaled, tau exact, bad
 * xs/ys refused named) so an agent compares judge or retrieval rankings
 * exactly with ties handled, reconfigure / query-before-configure
 * refused named, host-owned and journaled. `kendallTau({name?, op, xs?,
 * ys?, probe?})` with op "configure" | "query" | "status". Configure xs
 * 1,2,3,4,5, ys 1,3,2,5,4 journaling
 * tau:0.600000|concordant:8.000000|discordant:2.000000 and pairs 10;
 * query probe 1 returns tau 0.600000 exact (bad xs, bad ys, bad probe
 * refused; query before configure refused). Status reports the
 * tau/pairs or empty. Config carries xs/ys/result/pairs= entries, query
 * history carries query=probeP:label:value entries. Journaled
 * (`kendall-tau-configured` / `kendall-tau-queried` /
 * `kendall-tau-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts kendall-tau list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `KendallTauRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface KendallTauSpec {
  name?: string;
  op: "configure" | "query" | "status";
  xs?: number[];
  ys?: number[];
  probe?: number;
}
export interface KendallTauResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function kendallTau(
  spec: KendallTauSpec,
): KendallTauResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `kendallTau spec ${JSON.stringify(spec)} is invalid — write kendallTau({ op: "configure", xs: [1, 2, 3, 4, 5], ys: [1, 3, 2, 5, 4] })`,
    );
  }
  return trapAndRefreshBoundLocals("kendallTau", withTrapSite(toJsonValue(spec, "kendallTau arg"), captureTrapSite())) as KendallTauResult;
}


// ------------------------------------------------------- local-outlier-factor
/**
 * LocalOutlierFactor trap (PM sequence 2026-12-24n slice 6): durable
 * named configure/query/status, exact local outlier factor over
 * configured points+neighbors (per-point factors journaled, factors
 * exact, bad points/neighbors refused named) so an agent flags
 * anomalous runs or embeddings relative to local density exactly,
 * reconfigure / query-before-configure refused named, host-owned and
 * journaled. `localOutlierFactor({name?, op, points?, neighbors?,
 * probe?})` with op "configure" | "query" | "status". Configure points
 * (0,0),(0,1),(1,0),(1,1),(0.5,0.5),(10,10), neighbors 2 journaling
 * lof1:0.967456|lof2:0.967456|lof3:0.967456|lof4:0.967456|lof5:1.108194|lof6:13.789145
 * and points 6; query probe 1 returns lof1 0.967456 exact (bad points,
 * bad neighbors, bad probe refused; query before configure refused).
 * Status reports the factors/points or empty. Config carries
 * points/neighbors/result/points= entries, query history carries
 * query=probeP:label:value entries. Journaled
 * (`local-outlier-factor-configured` / `local-outlier-factor-queried` /
 * `local-outlier-factor-status`), exact across SIGKILL replay, which
 * returns the stored result exactly once per call. Result: `{name, op,
 * status, key, value, items, total, count, changed, config,
 * computations}`. Queryable outside the run: `agentts
 * local-outlier-factor list <runId> [--name NAME] [--json]`. Bad
 * op/fields, the named refusals above, fields on the wrong op,
 * secret-named name/field, unknown fields, and direct-trap garbage
 * refuse named `LocalOutlierFactorRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface LocalOutlierFactorSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  neighbors?: number;
  probe?: number;
}
export interface LocalOutlierFactorResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function localOutlierFactor(
  spec: LocalOutlierFactorSpec,
): LocalOutlierFactorResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `localOutlierFactor spec ${JSON.stringify(spec)} is invalid — write localOutlierFactor({ op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [10, 10]], neighbors: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("localOutlierFactor", withTrapSite(toJsonValue(spec, "localOutlierFactor arg"), captureTrapSite())) as LocalOutlierFactorResult;
}


// ------------------------------------------------------- tabu-search
/**
 * TabuSearch trap (PM sequence 2026-12-24n slice 7): durable named
 * configure/query/status, exact tabu-search max-cut over configured
 * weights+initial+tenure+iterations (best partition/cut journaled, cut
 * exact, bad weights/initial/tenure/iterations refused named) so an
 * agent partitions work or graphs reproducibly escaping local optima,
 * reconfigure / query-before-configure refused named, host-owned and
 * journaled. `tabuSearch({name?, op, weights?, initial?, tenure?,
 * iterations?, probe?})` with op "configure" | "query" | "status".
 * Configure the 5-node weights, initial 0,0,0,0,0, tenure 2, iterations
 * 10 journaling cut:20.000000|best:0,1,0,1,0|moves:10.000000 and nodes
 * 5; query probe 1 returns cut 20.000000 exact (bad weights, bad
 * initial, bad tenure, bad iterations, bad probe refused; query before
 * configure refused). Status reports the cut/nodes or empty. Config
 * carries weights/initial/tenure/iterations/result/nodes= entries,
 * query history carries query=probeP:label:value entries. Journaled
 * (`tabu-search-configured` / `tabu-search-queried` /
 * `tabu-search-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts tabu-search list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `TabuSearchRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface TabuSearchSpec {
  name?: string;
  op: "configure" | "query" | "status";
  weights?: number[][];
  initial?: number[];
  tenure?: number;
  iterations?: number;
  probe?: number;
}
export interface TabuSearchResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function tabuSearch(
  spec: TabuSearchSpec,
): TabuSearchResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `tabuSearch spec ${JSON.stringify(spec)} is invalid — write tabuSearch({ op: "configure", weights: [[0, 3, 1, 4, 2], [3, 0, 5, 1, 3], [1, 5, 0, 2, 4], [4, 1, 2, 0, 3], [2, 3, 4, 3, 0]], initial: [0, 0, 0, 0, 0], tenure: 2, iterations: 10 })`,
    );
  }
  return trapAndRefreshBoundLocals("tabuSearch", withTrapSite(toJsonValue(spec, "tabuSearch arg"), captureTrapSite())) as TabuSearchResult;
}


// ------------------------------------------------------- spearman-correlation
/**
 * SpearmanCorrelation trap (PM sequence 2026-12-24o slice 1): durable
 * named configure/query/status, exact Spearman rank correlation over
 * configured xs+ys (rho/pairs/tied journaled, rho exact, bad xs/ys
 * refused named) so an agent compares judge or retrieval rankings
 * monotonically exactly, reconfigure / query-before-configure refused
 * named, host-owned and journaled. `spearmanCorrelation({name?, op,
 * xs?, ys?, probe?})` with op "configure" | "query" | "status".
 * Configure xs 10,20,20,40,50,60 and ys 3,1,2,2,5,4 journaling
 * rho:0.544118|pairs:6.000000|tied:4.000000 and pairs 6; query probe 1
 * returns rho 0.544118 exact (bad xs, bad ys, bad probe refused; query
 * before configure refused). Status reports the rho/pairs or empty.
 * Config carries xs/ys/result/pairs= entries, query history carries
 * query=probeP:label:value entries. Journaled
 * (`spearman-correlation-configured` / `spearman-correlation-queried` /
 * `spearman-correlation-status`), exact across SIGKILL replay, which
 * returns the stored result exactly once per call. Result: `{name, op,
 * status, key, value, items, total, count, changed, config,
 * computations}`. Queryable outside the run: `agentts
 * spearman-correlation list <runId> [--name NAME] [--json]`. Bad
 * op/fields, the named refusals above, fields on the wrong op,
 * secret-named name/field, unknown fields, and direct-trap garbage
 * refuse named `SpearmanCorrelationRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface SpearmanCorrelationSpec {
  name?: string;
  op: "configure" | "query" | "status";
  xs?: number[];
  ys?: number[];
  probe?: number;
}
export interface SpearmanCorrelationResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function spearmanCorrelation(
  spec: SpearmanCorrelationSpec,
): SpearmanCorrelationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `spearmanCorrelation spec ${JSON.stringify(spec)} is invalid — write spearmanCorrelation({ op: "configure", xs: [10, 20, 20, 40, 50, 60], ys: [3, 1, 2, 2, 5, 4] })`,
    );
  }
  return trapAndRefreshBoundLocals("spearmanCorrelation", withTrapSite(toJsonValue(spec, "spearmanCorrelation arg"), captureTrapSite())) as SpearmanCorrelationResult;
}


// ------------------------------------------------------- wilcoxon-signed-rank
/**
 * WilcoxonSignedRank trap (PM sequence 2026-12-24o slice 2): durable
 * named configure/query/status, exact Wilcoxon signed-rank test over
 * configured before+after (wplus/wminus/w journaled, w exact, bad
 * before/after refused named) so an agent tests paired eval
 * improvements exactly without normality assumptions, reconfigure /
 * query-before-configure refused named, host-owned and journaled.
 * `wilcoxonSignedRank({name?, op, before?, after?, probe?})` with op
 * "configure" | "query" | "status". Configure before 5,7,6,8,5,9,7,6
 * and after 7,7,9,8,8,12,6,10 journaling
 * wplus:20.000000|wminus:1.000000|w:1.000000 and ranked 6; query probe
 * 1 returns wplus 20.000000 exact (bad before, bad after, bad probe
 * refused; query before configure refused). Status reports the
 * wplus/ranked or empty. Config carries before/after/result/ranked=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`wilcoxon-signed-rank-configured` /
 * `wilcoxon-signed-rank-queried` / `wilcoxon-signed-rank-status`),
 * exact across SIGKILL replay, which returns the stored result exactly
 * once per call. Result: `{name, op, status, key, value, items, total,
 * count, changed, config, computations}`. Queryable outside the run:
 * `agentts wilcoxon-signed-rank list <runId> [--name NAME] [--json]`.
 * Bad op/fields, the named refusals above, fields on the wrong op,
 * secret-named name/field, unknown fields, and direct-trap garbage
 * refuse named `WilcoxonSignedRankRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface WilcoxonSignedRankSpec {
  name?: string;
  op: "configure" | "query" | "status";
  before?: number[];
  after?: number[];
  probe?: number;
}
export interface WilcoxonSignedRankResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function wilcoxonSignedRank(
  spec: WilcoxonSignedRankSpec,
): WilcoxonSignedRankResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `wilcoxonSignedRank spec ${JSON.stringify(spec)} is invalid — write wilcoxonSignedRank({ op: "configure", before: [5, 7, 6, 8, 5, 9, 7, 6], after: [7, 7, 9, 8, 8, 12, 6, 10] })`,
    );
  }
  return trapAndRefreshBoundLocals("wilcoxonSignedRank", withTrapSite(toJsonValue(spec, "wilcoxonSignedRank arg"), captureTrapSite())) as WilcoxonSignedRankResult;
}


// ------------------------------------------------------- chi-squared-test
/**
 * ChiSquaredTest trap (PM sequence 2026-12-24o slice 3): durable named
 * configure/query/status, exact chi-squared goodness-of-fit over
 * configured observed+expected (chi2/df/maxcell journaled, chi2 exact,
 * bad observed/expected refused named) so an agent tests whether
 * outcome or category counts match a claimed distribution exactly,
 * reconfigure / query-before-configure refused named, host-owned and
 * journaled. `chiSquaredTest({name?, op, observed?, expected?,
 * probe?})` with op "configure" | "query" | "status". Configure
 * observed 18,22,15,25,20 and expected 20,20,20,20,20 journaling
 * chi2:2.900000|df:4.000000|maxcell:1.250000 and cells 5; query probe 1
 * returns chi2 2.900000 exact (bad observed, bad expected, bad probe
 * refused; query before configure refused). Status reports the
 * chi2/cells or empty. Config carries observed/expected/result/cells=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`chi-squared-test-configured` / `chi-squared-test-queried`
 * / `chi-squared-test-status`), exact across SIGKILL replay, which
 * returns the stored result exactly once per call. Result: `{name, op,
 * status, key, value, items, total, count, changed, config,
 * computations}`. Queryable outside the run: `agentts chi-squared-test
 * list <runId> [--name NAME] [--json]`. Bad op/fields, the named
 * refusals above, fields on the wrong op, secret-named name/field,
 * unknown fields, and direct-trap garbage refuse named
 * `ChiSquaredTestRefusal`, nothing journaled. Host-owned: mock
 * included, identical.
 */
export interface ChiSquaredTestSpec {
  name?: string;
  op: "configure" | "query" | "status";
  observed?: number[];
  expected?: number[];
  probe?: number;
}
export interface ChiSquaredTestResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function chiSquaredTest(
  spec: ChiSquaredTestSpec,
): ChiSquaredTestResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `chiSquaredTest spec ${JSON.stringify(spec)} is invalid — write chiSquaredTest({ op: "configure", observed: [18, 22, 15, 25, 20], expected: [20, 20, 20, 20, 20] })`,
    );
  }
  return trapAndRefreshBoundLocals("chiSquaredTest", withTrapSite(toJsonValue(spec, "chiSquaredTest arg"), captureTrapSite())) as ChiSquaredTestResult;
}


// ------------------------------------------------------- particle-swarm
/**
 * ParticleSwarm trap (PM sequence 2026-12-24o slice 4): durable named
 * configure/query/status, exact seeded particle-swarm optimization of
 * the sphere objective over configured
 * bounds+coefficients+seed+particles+iterations
 * (best/position/evaluations journaled, best exact, bad
 * bounds/coefficients/seed/particles/iterations refused named) so an
 * agent searches continuous spaces reproducibly with a journaled best,
 * reconfigure / query-before-configure refused named, host-owned and
 * journaled. `particleSwarm({name?, op, bounds?, coefficients?, seed?,
 * particles?, iterations?, probe?})` with op "configure" | "query" |
 * "status". Configure bounds -5,5/-5,5, coefficients 0.7,1.4,1.4, seed
 * 42, particles 12, iterations 25 journaling
 * best:0.000009|position:-0.001794,-0.002449|evaluations:312.000000 and
 * dimensions 2; query probe 1 returns best 0.000009 exact (bad bounds,
 * bad coefficients, bad seed, bad particles, bad iterations, bad probe
 * refused; query before configure refused). Status reports the
 * best/dimensions or empty. Config carries
 * bounds/coefficients/seed/particles/iterations/result/dimensions=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`particle-swarm-configured` / `particle-swarm-queried` /
 * `particle-swarm-status`), exact across SIGKILL replay, which returns
 * the stored result exactly once per call. Result: `{name, op, status,
 * key, value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts particle-swarm list <runId>
 * [--name NAME] [--json]`. Bad op/fields, the named refusals above,
 * fields on the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `ParticleSwarmRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface ParticleSwarmSpec {
  name?: string;
  op: "configure" | "query" | "status";
  bounds?: number[][];
  coefficients?: number[];
  seed?: number;
  particles?: number;
  iterations?: number;
  probe?: number;
}
export interface ParticleSwarmResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function particleSwarm(
  spec: ParticleSwarmSpec,
): ParticleSwarmResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `particleSwarm spec ${JSON.stringify(spec)} is invalid — write particleSwarm({ op: "configure", bounds: [[-5, 5], [-5, 5]], coefficients: [0.7, 1.4, 1.4], seed: 42, particles: 12, iterations: 25 })`,
    );
  }
  return trapAndRefreshBoundLocals("particleSwarm", withTrapSite(toJsonValue(spec, "particleSwarm arg"), captureTrapSite())) as ParticleSwarmResult;
}


// ------------------------------------------------------- nelder-mead
/**
 * NelderMead trap (PM sequence 2026-12-24o slice 5): durable named
 * configure/query/status, exact Nelder-Mead simplex minimization of the
 * Rosenbrock objective over configured
 * start+step+coefficients+iterations (best/point/evaluations journaled,
 * best exact, bad start/step/coefficients/iterations refused named) so
 * an agent optimizes derivative-free objectives reproducibly with a
 * journaled best, reconfigure / query-before-configure refused named,
 * host-owned and journaled. `nelderMead({name?, op, start?, step?,
 * coefficients?, iterations?, probe?})` with op "configure" | "query" |
 * "status". Configure start -1,1, step 0.5, coefficients 1,2,0.5,0.5,
 * iterations 40 journaling
 * best:0.362359|point:0.445361,0.174951|evaluations:74.000000 and
 * dimensions 2; query probe 1 returns best 0.362359 exact (bad start,
 * bad step, bad coefficients, bad iterations, bad probe refused; query
 * before configure refused). Status reports the best/dimensions or
 * empty. Config carries
 * start/step/coefficients/iterations/result/dimensions= entries, query
 * history carries query=probeP:label:value entries. Journaled
 * (`nelder-mead-configured` / `nelder-mead-queried` /
 * `nelder-mead-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts nelder-mead list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `NelderMeadRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface NelderMeadSpec {
  name?: string;
  op: "configure" | "query" | "status";
  start?: number[];
  step?: number;
  coefficients?: number[];
  iterations?: number;
  probe?: number;
}
export interface NelderMeadResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function nelderMead(
  spec: NelderMeadSpec,
): NelderMeadResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `nelderMead spec ${JSON.stringify(spec)} is invalid — write nelderMead({ op: "configure", start: [-1, 1], step: 0.5, coefficients: [1, 2, 0.5, 0.5], iterations: 40 })`,
    );
  }
  return trapAndRefreshBoundLocals("nelderMead", withTrapSite(toJsonValue(spec, "nelderMead arg"), captureTrapSite())) as NelderMeadResult;
}


// ------------------------------------------------------- spectral-clustering
/**
 * SpectralClustering trap (PM sequence 2026-12-24o slice 6): durable
 * named configure/query/status, exact spectral clustering (normalized
 * Laplacian, Fiedler sign split) over configured adjacency
 * (cut/labels/fiedler journaled, cut exact, bad adjacency refused
 * named) so an agent partitions dependency or agent graphs by
 * connectivity exactly, reconfigure / query-before-configure refused
 * named, host-owned and journaled. `spectralClustering({name?, op,
 * adjacency?, probe?})` with op "configure" | "query" | "status".
 * Configure the 6-node adjacency (two weight-5 triangles, bridge 2-3
 * weight 1) journaling
 * cut:1.000000|labels:1,1,1,0,0,0|fiedler:0.418536,0.418536,0.386853,-0.386853,-0.418536,-0.418536
 * and nodes 6; query probe 1 returns cut 1.000000 exact (bad adjacency,
 * bad probe refused; query before configure refused). Status reports
 * the cut/nodes or empty. Config carries adjacency/result/nodes=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`spectral-clustering-configured` /
 * `spectral-clustering-queried` / `spectral-clustering-status`), exact
 * across SIGKILL replay, which returns the stored result exactly once
 * per call. Result: `{name, op, status, key, value, items, total,
 * count, changed, config, computations}`. Queryable outside the run:
 * `agentts spectral-clustering list <runId> [--name NAME] [--json]`.
 * Bad op/fields, the named refusals above, fields on the wrong op,
 * secret-named name/field, unknown fields, and direct-trap garbage
 * refuse named `SpectralClusteringRefusal`, nothing journaled.
 * Host-owned: mock included, identical.
 */
export interface SpectralClusteringSpec {
  name?: string;
  op: "configure" | "query" | "status";
  adjacency?: number[][];
  probe?: number;
}
export interface SpectralClusteringResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function spectralClustering(
  spec: SpectralClusteringSpec,
): SpectralClusteringResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `spectralClustering spec ${JSON.stringify(spec)} is invalid — write spectralClustering({ op: "configure", adjacency: [[0, 5, 5, 0, 0, 0], [5, 0, 5, 0, 0, 0], [5, 5, 0, 1, 0, 0], [0, 0, 1, 0, 5, 5], [0, 0, 0, 5, 0, 5], [0, 0, 0, 5, 5, 0]] })`,
    );
  }
  return trapAndRefreshBoundLocals("spectralClustering", withTrapSite(toJsonValue(spec, "spectralClustering arg"), captureTrapSite())) as SpectralClusteringResult;
}


// ------------------------------------------------------- mean-shift
/**
 * MeanShift trap (PM sequence 2026-12-24o slice 7): durable named
 * configure/query/status, exact Gaussian mean-shift clustering over
 * configured points+bandwidth+iterations (clusters/centers/largest
 * journaled, clusters exact, bad points/bandwidth/iterations refused
 * named) so an agent finds density modes in scores or embeddings
 * reproducibly with journaled centers, reconfigure /
 * query-before-configure refused named, host-owned and journaled.
 * `meanShift({name?, op, points?, bandwidth?, iterations?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 points (two
 * blobs near 0,0 and 5,5), bandwidth 1, iterations 50 journaling
 * clusters:2.000000|centers:0.050155,0.025078,5.025078,5.050155|largest:4.000000
 * and samples 8; query probe 1 returns clusters 2.000000 exact (bad
 * points, bad bandwidth, bad iterations, bad probe refused; query
 * before configure refused). Status reports the clusters/samples or
 * empty. Config carries points/bandwidth/iterations/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`mean-shift-configured` / `mean-shift-queried` /
 * `mean-shift-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts mean-shift list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `MeanShiftRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface MeanShiftSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  bandwidth?: number;
  iterations?: number;
  probe?: number;
}
export interface MeanShiftResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function meanShift(
  spec: MeanShiftSpec,
): MeanShiftResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `meanShift spec ${JSON.stringify(spec)} is invalid — write meanShift({ op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 1, iterations: 50 })`,
    );
  }
  return trapAndRefreshBoundLocals("meanShift", withTrapSite(toJsonValue(spec, "meanShift arg"), captureTrapSite())) as MeanShiftResult;
}


// ------------------------------------------------------- affinity-propagation
/**
 * AffinityPropagation trap (PM sequence 2026-12-24p slice 1): durable named
 * configure/query/status, exact affinity-propagation message passing over configured points+preference+damping+iterations (clusters/exemplars/largest journaled, clusters exact, bad points/preference/damping/iterations refused named) so an agent clusters scores or embeddings around real exemplar points without fixing k in advance, reproducibly with journaled exemplars,
 * reconfigure / query-before-configure refused named, host-owned and journaled.
 * `affinityPropagation({name?, op, points?, preference?, damping?, iterations?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 points (two blobs near 0,0 and 5,5), preference -10, damping 0.5, iterations 100 journaling
 * clusters:2.000000|exemplars:0.000000,4.000000|largest:4.000000
 * and samples 8; query probe 1 returns clusters 2.000000 exact (bad
 * points, bad preference, bad damping, bad iterations, bad probe refused; query
 * before configure refused). Status reports the clusters/samples or
 * empty. Config carries points/preference/damping/iterations/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`affinity-propagation-configured` / `affinity-propagation-queried` /
 * `affinity-propagation-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts affinity-propagation list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `AffinityPropagationRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface AffinityPropagationSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  preference?: number;
  damping?: number;
  iterations?: number;
  probe?: number;
}
export interface AffinityPropagationResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function affinityPropagation(
  spec: AffinityPropagationSpec,
): AffinityPropagationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `affinityPropagation spec ${JSON.stringify(spec)} is invalid — write affinityPropagation({ op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], preference: -10, damping: 0.5, iterations: 100 })`,
    );
  }
  return trapAndRefreshBoundLocals("affinityPropagation", withTrapSite(toJsonValue(spec, "affinityPropagation arg"), captureTrapSite())) as AffinityPropagationResult;
}


// ------------------------------------------------------- gaussian-process
/**
 * GaussianProcess trap (PM sequence 2026-12-24p slice 2): durable named
 * configure/query/status, exact Gaussian-process regression (RBF kernel, Cholesky solve) over configured xs+ys+targets+lengthScale+noise (mean/variance/targets journaled, mean exact, bad xs/ys/targets/lengthScale/noise refused named) so an agent predicts metric values at new inputs with calibrated uncertainty, reproducibly with journaled means and variances,
 * reconfigure / query-before-configure refused named, host-owned and journaled.
 * `gaussianProcess({name?, op, xs?, ys?, targets?, lengthScale?, noise?, probe?})`
 * with op "configure" | "query" | "status". Configure xs 0,1,2,3, ys 0,1,0.5,1.5, targets 0.5,1.5,2.5, lengthScale 1, noise 0.01 journaling
 * mean:0.693251,0.723074,0.870984|variance:0.022730,0.017485,0.022730|targets:3.000000
 * and samples 4; query probe 1 returns mean 0.693251 exact (bad
 * xs, bad ys, bad targets, bad lengthScale, bad noise, bad probe refused; query
 * before configure refused). Status reports the mean/samples or
 * empty. Config carries xs/ys/targets/lengthScale/noise/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`gaussian-process-configured` / `gaussian-process-queried` /
 * `gaussian-process-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts gaussian-process list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `GaussianProcessRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface GaussianProcessSpec {
  name?: string;
  op: "configure" | "query" | "status";
  xs?: number[];
  ys?: number[];
  targets?: number[];
  lengthScale?: number;
  noise?: number;
  probe?: number;
}
export interface GaussianProcessResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function gaussianProcess(
  spec: GaussianProcessSpec,
): GaussianProcessResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `gaussianProcess spec ${JSON.stringify(spec)} is invalid — write gaussianProcess({ op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0.5, 1.5], targets: [0.5, 1.5, 2.5], lengthScale: 1, noise: 0.01 })`,
    );
  }
  return trapAndRefreshBoundLocals("gaussianProcess", withTrapSite(toJsonValue(spec, "gaussianProcess arg"), captureTrapSite())) as GaussianProcessResult;
}


// ------------------------------------------------------- birch-clustering
/**
 * BirchClustering trap (PM sequence 2026-12-24p slice 3): durable named
 * configure/query/status, exact BIRCH CF-tree clustering over configured points+threshold (clusters/centroids/largest journaled, clusters exact, bad points/threshold refused named) so an agent summarises a stream of scores or embeddings into clustering features in one pass, reproducibly with journaled centroids,
 * reconfigure / query-before-configure refused named, host-owned and journaled.
 * `birchClustering({name?, op, points?, threshold?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 points (two blobs near 0,0 and 5,5), threshold 0.5 journaling
 * clusters:2.000000|centroids:0.050000,0.025000,5.025000,5.050000|largest:4.000000
 * and samples 8; query probe 1 returns clusters 2.000000 exact (bad
 * points, bad threshold, bad probe refused; query
 * before configure refused). Status reports the clusters/samples or
 * empty. Config carries points/threshold/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`birch-clustering-configured` / `birch-clustering-queried` /
 * `birch-clustering-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts birch-clustering list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `BirchClusteringRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface BirchClusteringSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  threshold?: number;
  probe?: number;
}
export interface BirchClusteringResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function birchClustering(
  spec: BirchClusteringSpec,
): BirchClusteringResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `birchClustering spec ${JSON.stringify(spec)} is invalid — write birchClustering({ op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], threshold: 0.5 })`,
    );
  }
  return trapAndRefreshBoundLocals("birchClustering", withTrapSite(toJsonValue(spec, "birchClustering arg"), captureTrapSite())) as BirchClusteringResult;
}


// ------------------------------------------------------- hdbscan
/**
 * Hdbscan trap (PM sequence 2026-12-24p slice 4): durable named
 * configure/query/status, exact HDBSCAN (mutual reachability, MST, condensed tree, stability selection) over configured points+minClusterSize+minSamples (clusters/labels/noise journaled, clusters exact, bad points/minClusterSize/minSamples refused named) so an agent finds variable-density clusters in scores or embeddings and labels noise points, reproducibly with journaled labels,
 * reconfigure / query-before-configure refused named, host-owned and journaled.
 * `hdbscan({name?, op, points?, minClusterSize?, minSamples?, probe?})`
 * with op "configure" | "query" | "status". Configure the 9 points (two blobs near 0,0 and 3,3 plus noise at 10,10), minClusterSize 3, minSamples 2 journaling
 * clusters:2.000000|labels:0.000000,0.000000,0.000000,0.000000,1.000000,1.000000,1.000000,1.000000,-1.000000|noise:1.000000
 * and samples 9; query probe 1 returns clusters 2.000000 exact (bad
 * points, bad minClusterSize, bad minSamples, bad probe refused; query
 * before configure refused). Status reports the clusters/samples or
 * empty. Config carries points/minClusterSize/minSamples/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`hdbscan-configured` / `hdbscan-queried` /
 * `hdbscan-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts hdbscan list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `HdbscanRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface HdbscanSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  minClusterSize?: number;
  minSamples?: number;
  probe?: number;
}
export interface HdbscanResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function hdbscan(
  spec: HdbscanSpec,
): HdbscanResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `hdbscan spec ${JSON.stringify(spec)} is invalid — write hdbscan({ op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [3, 3], [3.2, 2.9], [2.8, 3.1], [3.1, 3.2], [10, 10]], minClusterSize: 3, minSamples: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("hdbscan", withTrapSite(toJsonValue(spec, "hdbscan arg"), captureTrapSite())) as HdbscanResult;
}


// ------------------------------------------------------- local-linear-embedding
/**
 * LocalLinearEmbedding trap (PM sequence 2026-12-24p slice 5): durable named
 * configure/query/status, exact locally linear embedding over configured points+neighbors+dimensions (dimensions/embedding/eigenvalues journaled, dimensions exact, bad points/neighbors/dimensions refused named) so an agent reduces embedding dimensionality while preserving local geometry, reproducibly with journaled coordinates,
 * reconfigure / query-before-configure refused named, host-owned and journaled.
 * `localLinearEmbedding({name?, op, points?, neighbors?, dimensions?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 curve points, neighbors 3, dimensions 2 journaling
 * dimensions:2.000000|embedding:-0.446145,0.634953,-0.366763,0.154250,-0.264052,-0.226428,-0.137888,-0.414870,0.012177,-0.396478,0.187643,-0.206420,0.390883,0.075276,0.624144,0.379715|eigenvalues:0.000000,0.003030
 * and samples 8; query probe 1 returns dimensions 2.000000 exact (bad
 * points, bad neighbors, bad dimensions, bad probe refused; query
 * before configure refused). Status reports the dimensions/samples or
 * empty. Config carries points/neighbors/dimensions/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`local-linear-embedding-configured` / `local-linear-embedding-queried` /
 * `local-linear-embedding-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts local-linear-embedding list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `LocalLinearEmbeddingRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface LocalLinearEmbeddingSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  neighbors?: number;
  dimensions?: number;
  probe?: number;
}
export interface LocalLinearEmbeddingResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function localLinearEmbedding(
  spec: LocalLinearEmbeddingSpec,
): LocalLinearEmbeddingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `localLinearEmbedding spec ${JSON.stringify(spec)} is invalid — write localLinearEmbedding({ op: "configure", points: [[0, 0], [1, 0.2], [2, 0.8], [3, 1.8], [4, 3.2], [5, 5], [6, 7.2], [7, 9.8]], neighbors: 3, dimensions: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("localLinearEmbedding", withTrapSite(toJsonValue(spec, "localLinearEmbedding arg"), captureTrapSite())) as LocalLinearEmbeddingResult;
}


// ------------------------------------------------------- k-medoids
/**
 * KMedoids trap (PM sequence 2026-12-24p slice 6): durable named
 * configure/query/status, exact k-medoids (PAM alternate) over configured points+clusters+iterations (clusters/medoids/cost journaled, clusters exact, bad points/clusters/iterations refused named) so an agent clusters scores or embeddings around real representative points robustly, reproducibly with journaled medoids and cost,
 * reconfigure / query-before-configure refused named, host-owned and journaled.
 * `kMedoids({name?, op, points?, clusters?, iterations?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 points (two blobs near 0,0 and 5,5), clusters 2, iterations 20 journaling
 * clusters:2.000000|medoids:0.000000,4.000000|cost:1.341641
 * and samples 8; query probe 1 returns clusters 2.000000 exact (bad
 * points, bad clusters, bad iterations, bad probe refused; query
 * before configure refused). Status reports the clusters/samples or
 * empty. Config carries points/clusters/iterations/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`k-medoids-configured` / `k-medoids-queried` /
 * `k-medoids-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts k-medoids list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `KMedoidsRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface KMedoidsSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  clusters?: number;
  iterations?: number;
  probe?: number;
}
export interface KMedoidsResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function kMedoids(
  spec: KMedoidsSpec,
): KMedoidsResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `kMedoids spec ${JSON.stringify(spec)} is invalid — write kMedoids({ op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], clusters: 2, iterations: 20 })`,
    );
  }
  return trapAndRefreshBoundLocals("kMedoids", withTrapSite(toJsonValue(spec, "kMedoids arg"), captureTrapSite())) as KMedoidsResult;
}


// ------------------------------------------------------- fuzzy-c-means
/**
 * FuzzyCMeans trap (PM sequence 2026-12-24p slice 7): durable named
 * configure/query/status, exact fuzzy c-means over configured points+clusters+fuzzifier+iterations (clusters/centers/objective journaled, clusters exact, bad points/clusters/fuzzifier/iterations refused named) so an agent soft-clusters scores or embeddings with graded membership, reproducibly with journaled centers and objective,
 * reconfigure / query-before-configure refused named, host-owned and journaled.
 * `fuzzyCMeans({name?, op, points?, clusters?, fuzzifier?, iterations?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 points (two blobs near 0,0 and 5,5), clusters 2, fuzzifier 2, iterations 100 journaling
 * clusters:2.000000|centers:0.050015,0.025004,5.025009,5.050010|objective:0.274742
 * and samples 8; query probe 1 returns clusters 2.000000 exact (bad
 * points, bad clusters, bad fuzzifier, bad iterations, bad probe refused; query
 * before configure refused). Status reports the clusters/samples or
 * empty. Config carries points/clusters/fuzzifier/iterations/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`fuzzy-c-means-configured` / `fuzzy-c-means-queried` /
 * `fuzzy-c-means-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts fuzzy-c-means list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `FuzzyCMeansRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface FuzzyCMeansSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  clusters?: number;
  fuzzifier?: number;
  iterations?: number;
  probe?: number;
}
export interface FuzzyCMeansResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function fuzzyCMeans(
  spec: FuzzyCMeansSpec,
): FuzzyCMeansResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `fuzzyCMeans spec ${JSON.stringify(spec)} is invalid — write fuzzyCMeans({ op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], clusters: 2, fuzzifier: 2, iterations: 100 })`,
    );
  }
  return trapAndRefreshBoundLocals("fuzzyCMeans", withTrapSite(toJsonValue(spec, "fuzzyCMeans arg"), captureTrapSite())) as FuzzyCMeansResult;
}

// ------------------------------------------------------- optics-clustering
/**
 * OpticsClustering trap (PM sequence 2026-12-24q slice 1): durable named configure/query/status, exact OPTICS density ordering with epsilon extraction over configured points+epsilon+minPoints (clusters/labels/noise journaled, clusters exact, bad points/epsilon/minPoints refused named) so an agent finds density clusters in scores or embeddings and labels noise points without fixing k in advance, reproducibly with journaled labels, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `opticsClustering({name?, op, points?, epsilon?, minPoints?, probe?})`
 * with op "configure" | "query" | "status". Configure the 9 points (two blobs near 0,0 and 5,5 plus a far noise point), epsilon 1, minPoints 3 journaling
 * clusters:2.000000|labels:0.000000,0.000000,0.000000,0.000000,1.000000,1.000000,1.000000,1.000000,-1.000000|noise:1.000000
 * and samples 9; query probe 1 returns clusters 2.000000 exact (bad
 * points, bad epsilon, bad minPoints, bad probe refused; query
 * before configure refused). Status reports the clusters/samples or
 * empty. Config carries points/epsilon/minPoints/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`optics-clustering-configured` / `optics-clustering-queried` /
 * `optics-clustering-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts optics-clustering list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `OpticsClusteringRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface OpticsClusteringSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  epsilon?: number;
  minPoints?: number;
  probe?: number;
}
export interface OpticsClusteringResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function opticsClustering(
  spec: OpticsClusteringSpec,
): OpticsClusteringResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `opticsClustering spec ${JSON.stringify(spec)} is invalid — write opticsClustering({ op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2], [20, 20]], epsilon: 1, minPoints: 3 })`,
    );
  }
  return trapAndRefreshBoundLocals("opticsClustering", withTrapSite(toJsonValue(spec, "opticsClustering arg"), captureTrapSite())) as OpticsClusteringResult;
}

// ------------------------------------------------------- kernel-pca
/**
 * KernelPca trap (PM sequence 2026-12-24q slice 2): durable named configure/query/status, exact kernel PCA (centered RBF kernel, Jacobi eigendecomposition) over configured points+gamma+dimensions (dimensions/eigenvalues/projection journaled, dimensions exact, bad points/gamma/dimensions refused named) so an agent reduces nonlinear embedding structure to a few coordinates, reproducibly with journaled eigenvalues and projection, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `kernelPca({name?, op, points?, gamma?, dimensions?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 points (two blobs near 0,0 and 5,5), gamma 0.1, dimensions 2 journaling
 * dimensions:2.000000|eigenvalues:0.493167,0.002506|projection:0.704846,-0.000528,0.701532,0.001501,0.700868,0.070239,0.701781,-0.071219,-0.704117,0.000416,-0.701112,-0.070383,-0.700084,0.071290,-0.703713,-0.001316
 * and samples 8; query probe 1 returns dimensions 2.000000 exact (bad
 * points, bad gamma, bad dimensions, bad probe refused; query
 * before configure refused). Status reports the dimensions/samples or
 * empty. Config carries points/gamma/dimensions/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`kernel-pca-configured` / `kernel-pca-queried` /
 * `kernel-pca-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts kernel-pca list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `KernelPcaRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface KernelPcaSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  gamma?: number;
  dimensions?: number;
  probe?: number;
}
export interface KernelPcaResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function kernelPca(
  spec: KernelPcaSpec,
): KernelPcaResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `kernelPca spec ${JSON.stringify(spec)} is invalid — write kernelPca({ op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gamma: 0.1, dimensions: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("kernelPca", withTrapSite(toJsonValue(spec, "kernelPca arg"), captureTrapSite())) as KernelPcaResult;
}

// ------------------------------------------------------- non-negative-matrix-factorization
/**
 * NonNegativeMatrixFactorization trap (PM sequence 2026-12-24q slice 3): durable named configure/query/status, exact non-negative matrix factorization (Lee-Seung multiplicative updates) over configured matrix+rank+iterations (rank/error/factors journaled, rank exact, bad matrix/rank/iterations refused named) so an agent factors count or score matrices into interpretable non-negative parts, reproducibly with journaled factors and reconstruction error, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `nonNegativeMatrixFactorization({name?, op, matrix?, rank?, iterations?, probe?})`
 * with op "configure" | "query" | "status". Configure the 4x3 count matrix, rank 2, iterations 100 journaling
 * rank:2.000000|error:3.156074|factors:3.052719,0.291828,2.057680,0.528256,0.098817,2.823660,0.307088,3.114149,1.727979,0.526544,0.112779,0.062876,0.926329,1.371532
 * and samples 4; query probe 1 returns rank 2.000000 exact (bad
 * matrix, bad rank, bad iterations, bad probe refused; query
 * before configure refused). Status reports the rank/samples or
 * empty. Config carries matrix/rank/iterations/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`non-negative-matrix-factorization-configured` / `non-negative-matrix-factorization-queried` /
 * `non-negative-matrix-factorization-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts non-negative-matrix-factorization list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `NonNegativeMatrixFactorizationRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface NonNegativeMatrixFactorizationSpec {
  name?: string;
  op: "configure" | "query" | "status";
  matrix?: number[][];
  rank?: number;
  iterations?: number;
  probe?: number;
}
export interface NonNegativeMatrixFactorizationResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function nonNegativeMatrixFactorization(
  spec: NonNegativeMatrixFactorizationSpec,
): NonNegativeMatrixFactorizationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `nonNegativeMatrixFactorization spec ${JSON.stringify(spec)} is invalid — write nonNegativeMatrixFactorization({ op: "configure", matrix: [[5, 3, 0], [4, 0, 2], [0, 4, 3], [1, 2, 5]], rank: 2, iterations: 100 })`,
    );
  }
  return trapAndRefreshBoundLocals("nonNegativeMatrixFactorization", withTrapSite(toJsonValue(spec, "nonNegativeMatrixFactorization arg"), captureTrapSite())) as NonNegativeMatrixFactorizationResult;
}

// ------------------------------------------------------- latent-dirichlet-allocation
/**
 * LatentDirichletAllocation trap (PM sequence 2026-12-24q slice 4): durable named configure/query/status, exact latent Dirichlet allocation (collapsed Gibbs sampling, seeded) over configured documents+topics+alpha+beta+iterations+seed (topics/perplexity/counts journaled, topics exact, bad documents/topics/alpha/beta/iterations/seed refused named) so an agent discovers topics in document or outcome counts reproducibly from a seed, with journaled perplexity and per-document topic counts, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `latentDirichletAllocation({name?, op, documents?, topics?, alpha?, beta?, iterations?, seed?, probe?})`
 * with op "configure" | "query" | "status". Configure the 4 documents over 6 words, topics 2, alpha 0.1, beta 0.01, iterations 50, seed 42 journaling
 * topics:2.000000|perplexity:3.431345|counts:9.000000,1.000000,10.000000,0.000000,1.000000,10.000000,1.000000,13.000000
 * and samples 4; query probe 1 returns topics 2.000000 exact (bad
 * documents, bad topics, bad alpha, bad beta, bad iterations, bad seed, bad probe refused; query
 * before configure refused). Status reports the topics/samples or
 * empty. Config carries documents/topics/alpha/beta/iterations/seed/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`latent-dirichlet-allocation-configured` / `latent-dirichlet-allocation-queried` /
 * `latent-dirichlet-allocation-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts latent-dirichlet-allocation list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `LatentDirichletAllocationRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface LatentDirichletAllocationSpec {
  name?: string;
  op: "configure" | "query" | "status";
  documents?: number[][];
  topics?: number;
  alpha?: number;
  beta?: number;
  iterations?: number;
  seed?: number;
  probe?: number;
}
export interface LatentDirichletAllocationResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function latentDirichletAllocation(
  spec: LatentDirichletAllocationSpec,
): LatentDirichletAllocationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `latentDirichletAllocation spec ${JSON.stringify(spec)} is invalid — write latentDirichletAllocation({ op: "configure", documents: [[5, 4, 0, 0, 1, 0], [4, 5, 1, 0, 0, 0], [0, 0, 1, 5, 4, 1], [0, 1, 0, 4, 5, 4]], topics: 2, alpha: 0.1, beta: 0.01, iterations: 50, seed: 42 })`,
    );
  }
  return trapAndRefreshBoundLocals("latentDirichletAllocation", withTrapSite(toJsonValue(spec, "latentDirichletAllocation arg"), captureTrapSite())) as LatentDirichletAllocationResult;
}

// ------------------------------------------------------- isomap
/**
 * Isomap trap (PM sequence 2026-12-24q slice 5): durable named configure/query/status, exact Isomap (kNN graph, Floyd geodesics, classical MDS) over configured points+neighbors+dimensions (dimensions/eigenvalues/embedding journaled, dimensions exact, bad points/neighbors/dimensions refused named) so an agent unfolds manifold embedding structure by geodesic distance, reproducibly with journaled eigenvalues and embedding, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `isomap({name?, op, points?, neighbors?, dimensions?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 points along a curve, neighbors 3, dimensions 2 journaling
 * dimensions:2.000000|eigenvalues:134.941198,0.148788|embedding:-5.144699,0.270283,-4.209213,-0.128420,-3.050450,-0.234366,-1.650330,0.025334,0.069645,-0.005025,2.123573,0.051359,4.540545,0.030346,7.320929,-0.009512
 * and samples 8; query probe 1 returns dimensions 2.000000 exact (bad
 * points, bad neighbors, bad dimensions, bad probe refused; query
 * before configure refused). Status reports the dimensions/samples or
 * empty. Config carries points/neighbors/dimensions/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`isomap-configured` / `isomap-queried` /
 * `isomap-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts isomap list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `IsomapRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface IsomapSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  neighbors?: number;
  dimensions?: number;
  probe?: number;
}
export interface IsomapResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function isomap(
  spec: IsomapSpec,
): IsomapResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `isomap spec ${JSON.stringify(spec)} is invalid — write isomap({ op: "configure", points: [[0, 0], [1, 0.2], [2, 0.8], [3, 1.8], [4, 3.2], [5, 5], [6, 7.2], [7, 9.8]], neighbors: 3, dimensions: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("isomap", withTrapSite(toJsonValue(spec, "isomap arg"), captureTrapSite())) as IsomapResult;
}

// ------------------------------------------------------- diffusion-map
/**
 * DiffusionMap trap (PM sequence 2026-12-24q slice 6): durable named configure/query/status, exact diffusion map (normalized Gaussian kernel eigendecomposition) over configured points+bandwidth+dimensions+steps (dimensions/eigenvalues/embedding journaled, dimensions exact, bad points/bandwidth/dimensions/steps refused named) so an agent embeds scores or embeddings by diffusion geometry, reproducibly with journaled eigenvalues and embedding, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `diffusionMap({name?, op, points?, bandwidth?, dimensions?, steps?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 points (two blobs near 0,0 and 5,5), bandwidth 1, dimensions 2, steps 1 journaling
 * dimensions:2.000000|eigenvalues:1.000000,0.024838|embedding:-0.179795,0.000000,-0.179795,0.000000,-0.179795,-0.006626,-0.179795,0.006626,0.179805,0.000000,0.179805,0.006050,0.179805,-0.006050,0.179805,0.000000
 * and samples 8; query probe 1 returns dimensions 2.000000 exact (bad
 * points, bad bandwidth, bad dimensions, bad steps, bad probe refused; query
 * before configure refused). Status reports the dimensions/samples or
 * empty. Config carries points/bandwidth/dimensions/steps/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`diffusion-map-configured` / `diffusion-map-queried` /
 * `diffusion-map-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts diffusion-map list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `DiffusionMapRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface DiffusionMapSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  bandwidth?: number;
  dimensions?: number;
  steps?: number;
  probe?: number;
}
export interface DiffusionMapResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function diffusionMap(
  spec: DiffusionMapSpec,
): DiffusionMapResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `diffusionMap spec ${JSON.stringify(spec)} is invalid — write diffusionMap({ op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 1, dimensions: 2, steps: 1 })`,
    );
  }
  return trapAndRefreshBoundLocals("diffusionMap", withTrapSite(toJsonValue(spec, "diffusionMap arg"), captureTrapSite())) as DiffusionMapResult;
}

// ------------------------------------------------------- truncated-svd
/**
 * TruncatedSvd trap (PM sequence 2026-12-24q slice 7): durable named configure/query/status, exact truncated SVD (Gram eigendecomposition) over configured matrix+rank (rank/singular/error journaled, rank exact, bad matrix/rank refused named) so an agent compresses score or embedding matrices to a low-rank approximation, reproducibly with journaled singular values and reconstruction error, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `truncatedSvd({name?, op, matrix?, rank?, probe?})`
 * with op "configure" | "query" | "status". Configure the 4x3 matrix, rank 2 journaling
 * rank:2.000000|singular:5.830952,4.000000|error:3.162278
 * and samples 4; query probe 1 returns rank 2.000000 exact (bad
 * matrix, bad rank, bad probe refused; query
 * before configure refused). Status reports the rank/samples or
 * empty. Config carries matrix/rank/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`truncated-svd-configured` / `truncated-svd-queried` /
 * `truncated-svd-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts truncated-svd list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `TruncatedSvdRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface TruncatedSvdSpec {
  name?: string;
  op: "configure" | "query" | "status";
  matrix?: number[][];
  rank?: number;
  probe?: number;
}
export interface TruncatedSvdResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function truncatedSvd(
  spec: TruncatedSvdSpec,
): TruncatedSvdResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `truncatedSvd spec ${JSON.stringify(spec)} is invalid — write truncatedSvd({ op: "configure", matrix: [[4, 1, 0], [1, 4, 1], [0, 1, 4], [2, 0, 2]], rank: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("truncatedSvd", withTrapSite(toJsonValue(spec, "truncatedSvd arg"), captureTrapSite())) as TruncatedSvdResult;
}

// ------------------------------------------------------- t-sne
/**
 * TSne trap (PM sequence 2026-12-24r slice 1): durable named configure/query/status, exact t-SNE (perplexity-calibrated affinities, deterministic seeded init, gradient descent) over configured points+perplexity+iterations+seed (perplexity/kl/embedding journaled, perplexity exact, bad points/perplexity/iterations/seed refused named) so an agent embeds score or embedding clusters in 2D, reproducibly from a seed, with journaled KL divergence and embedding, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `tSne({name?, op, points?, perplexity?, iterations?, seed?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 points, perplexity 2, iterations 250, seed 42 journaling
 * perplexity:2.000000|kl:0.092826|embedding:-3.253509,4.502457,-2.333618,5.169161,-4.293288,5.314800,-2.806343,3.262551,3.397300,-4.862385,4.126926,-5.962253,3.364996,-3.543761,2.315120,-5.207732
 * and samples 8; query probe 1 returns perplexity 2.000000 exact (bad
 * points, bad perplexity, bad iterations, bad seed, bad probe refused; query
 * before configure refused). Status reports the perplexity/samples or
 * empty. Config carries points/perplexity/iterations/seed/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`t-sne-configured` / `t-sne-queried` /
 * `t-sne-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts t-sne list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `TSneRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface TSneSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  perplexity?: number;
  iterations?: number;
  seed?: number;
  probe?: number;
}
export interface TSneResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function tSne(
  spec: TSneSpec,
): TSneResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `tSne spec ${JSON.stringify(spec)} is invalid — write tSne({ op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], perplexity: 2, iterations: 250, seed: 42 })`,
    );
  }
  return trapAndRefreshBoundLocals("tSne", withTrapSite(toJsonValue(spec, "tSne arg"), captureTrapSite())) as TSneResult;
}

// ------------------------------------------------------- umap
/**
 * Umap trap (PM sequence 2026-12-24r slice 2): durable named configure/query/status, exact UMAP-style fuzzy simplicial set + deterministic seeded gradient embedding over configured points+neighbors+epochs+seed (neighbors/loss/embedding journaled, neighbors exact, bad points/neighbors/epochs/seed refused named) so an agent embeds manifold structure preserving local neighborhoods, reproducibly from a seed, with journaled cross-entropy loss and embedding, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `umap({name?, op, points?, neighbors?, epochs?, seed?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 points, neighbors 3, epochs 200, seed 42 journaling
 * neighbors:3.000000|loss:0.307852|embedding:0.223597,1.534808,0.167985,1.615590,-0.047744,1.248182,0.593525,1.688515,0.103564,-1.597741,-1.433929,-0.351599,0.332960,-1.753819,-0.019956,-1.521000
 * and samples 8; query probe 1 returns neighbors 3.000000 exact (bad
 * points, bad neighbors, bad epochs, bad seed, bad probe refused; query
 * before configure refused). Status reports the neighbors/samples or
 * empty. Config carries points/neighbors/epochs/seed/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`umap-configured` / `umap-queried` /
 * `umap-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts umap list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `UmapRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface UmapSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  neighbors?: number;
  epochs?: number;
  seed?: number;
  probe?: number;
}
export interface UmapResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function umap(
  spec: UmapSpec,
): UmapResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `umap spec ${JSON.stringify(spec)} is invalid — write umap({ op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], neighbors: 3, epochs: 200, seed: 42 })`,
    );
  }
  return trapAndRefreshBoundLocals("umap", withTrapSite(toJsonValue(spec, "umap arg"), captureTrapSite())) as UmapResult;
}

// ------------------------------------------------------- self-organizing-map
/**
 * SelfOrganizingMap trap (PM sequence 2026-12-24r slice 3): durable named configure/query/status, exact Kohonen self-organizing map training over configured points+gridWidth+gridHeight+iterations+seed (units/error/weights journaled, units exact, bad points/gridWidth/gridHeight/iterations/seed refused named) so an agent maps scores or embeddings onto a topology-preserving grid, reproducibly from a seed, with journaled quantization error and unit weights, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `selfOrganizingMap({name?, op, points?, gridWidth?, gridHeight?, iterations?, seed?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 points, gridWidth 2, gridHeight 2, iterations 200, seed 42 journaling
 * units:4.000000|error:0.171302|weights:5.024416,5.053939,2.538248,2.538057,2.535855,2.535993,0.050114,0.022399
 * and samples 8; query probe 1 returns units 4.000000 exact (bad
 * points, bad gridWidth, bad gridHeight, bad iterations, bad seed, bad probe refused; query
 * before configure refused). Status reports the units/samples or
 * empty. Config carries points/gridWidth/gridHeight/iterations/seed/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`self-organizing-map-configured` / `self-organizing-map-queried` /
 * `self-organizing-map-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts self-organizing-map list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `SelfOrganizingMapRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface SelfOrganizingMapSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  gridWidth?: number;
  gridHeight?: number;
  iterations?: number;
  seed?: number;
  probe?: number;
}
export interface SelfOrganizingMapResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function selfOrganizingMap(
  spec: SelfOrganizingMapSpec,
): SelfOrganizingMapResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `selfOrganizingMap spec ${JSON.stringify(spec)} is invalid — write selfOrganizingMap({ op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gridWidth: 2, gridHeight: 2, iterations: 200, seed: 42 })`,
    );
  }
  return trapAndRefreshBoundLocals("selfOrganizingMap", withTrapSite(toJsonValue(spec, "selfOrganizingMap arg"), captureTrapSite())) as SelfOrganizingMapResult;
}

// ------------------------------------------------------- independent-component-analysis
/**
 * IndependentComponentAnalysis trap (PM sequence 2026-12-24r slice 4): durable named configure/query/status, exact FastICA (whitening, tanh contrast, symmetric decorrelation) over configured matrix+components+iterations (components/contrast/sources journaled, components exact, bad matrix/components/iterations refused named) so an agent separates mixed signal sources into independent components, reproducibly with journaled contrast and source signals, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `independentComponentAnalysis({name?, op, matrix?, components?, iterations?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8x3 matrix, components 2, iterations 100 journaling
 * components:2.000000|contrast:0.420275|sources:0.834588,-0.281441,-1.093633,0.901921,-1.178218,1.303704,-1.245551,0.758629,0.436506,1.384122,-0.832466,-1.304015,-0.990884,-0.670456,0.749636,1.227557
 * and samples 8; query probe 1 returns components 2.000000 exact (bad
 * matrix, bad components, bad iterations, bad probe refused; query
 * before configure refused). Status reports the components/samples or
 * empty. Config carries matrix/components/iterations/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`independent-component-analysis-configured` / `independent-component-analysis-queried` /
 * `independent-component-analysis-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts independent-component-analysis list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `IndependentComponentAnalysisRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface IndependentComponentAnalysisSpec {
  name?: string;
  op: "configure" | "query" | "status";
  matrix?: number[][];
  components?: number;
  iterations?: number;
  probe?: number;
}
export interface IndependentComponentAnalysisResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function independentComponentAnalysis(
  spec: IndependentComponentAnalysisSpec,
): IndependentComponentAnalysisResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `independentComponentAnalysis spec ${JSON.stringify(spec)} is invalid — write independentComponentAnalysis({ op: "configure", matrix: [[2, 1, 0], [1, 3, 1], [0, 1, 2], [3, 0, 1], [1, 2, 3], [4, 1, 1], [0, 3, 2], [2, 2, 0]], components: 2, iterations: 100 })`,
    );
  }
  return trapAndRefreshBoundLocals("independentComponentAnalysis", withTrapSite(toJsonValue(spec, "independentComponentAnalysis arg"), captureTrapSite())) as IndependentComponentAnalysisResult;
}

// ------------------------------------------------------- linear-discriminant-analysis
/**
 * LinearDiscriminantAnalysis trap (PM sequence 2026-12-24r slice 5): durable named configure/query/status, exact Fisher linear discriminant analysis (within/between scatter, generalized eigendecomposition) over configured points+labels+dimensions (dimensions/eigenvalues/projection journaled, dimensions exact, bad points/labels/dimensions refused named) so an agent projects labeled outcomes onto maximally separating axes, reproducibly with journaled eigenvalues and projection, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `linearDiscriminantAnalysis({name?, op, points?, labels?, dimensions?, probe?})`
 * with op "configure" | "query" | "status". Configure the 9 points, labels [0,0,0,1,1,1,2,2,2], dimensions 2 journaling
 * dimensions:2.000000|eigenvalues:159.441480,17.560630|projection:-0.387910,-3.029906,-0.395468,-2.359991,0.239661,-3.196399,-2.674224,1.552303,-2.681782,2.222219,-2.801325,0.934015,2.915591,1.262038,2.996966,1.971971,2.788490,0.643750
 * and samples 9; query probe 1 returns dimensions 2.000000 exact (bad
 * points, bad labels, bad dimensions, bad probe refused; query
 * before configure refused). Status reports the dimensions/samples or
 * empty. Config carries points/labels/dimensions/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`linear-discriminant-analysis-configured` / `linear-discriminant-analysis-queried` /
 * `linear-discriminant-analysis-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts linear-discriminant-analysis list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `LinearDiscriminantAnalysisRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface LinearDiscriminantAnalysisSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  labels?: number[];
  dimensions?: number;
  probe?: number;
}
export interface LinearDiscriminantAnalysisResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function linearDiscriminantAnalysis(
  spec: LinearDiscriminantAnalysisSpec,
): LinearDiscriminantAnalysisResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `linearDiscriminantAnalysis spec ${JSON.stringify(spec)} is invalid — write linearDiscriminantAnalysis({ op: "configure", points: [[0, 0], [0.6, 0.3], [-0.4, 0.5], [5, 0], [5.6, 0.3], [4.5, -0.4], [2.5, 5], [3.1, 5.4], [2, 4.6]], labels: [0, 0, 0, 1, 1, 1, 2, 2, 2], dimensions: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("linearDiscriminantAnalysis", withTrapSite(toJsonValue(spec, "linearDiscriminantAnalysis arg"), captureTrapSite())) as LinearDiscriminantAnalysisResult;
}

// ------------------------------------------------------- elastic-net
/**
 * ElasticNet trap (PM sequence 2026-12-24r slice 6): durable named configure/query/status, exact elastic-net coordinate descent over configured matrix+targets+lambda+alpha+iterations (lambda/weights/error journaled, lambda exact, bad matrix/targets/lambda/alpha/iterations refused named) so an agent fits sparse-stable regression weights, reproducibly with journaled weights and root-mean-square error, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `elasticNet({name?, op, matrix?, targets?, lambda?, alpha?, iterations?, probe?})`
 * with op "configure" | "query" | "status". Configure the 6x3 matrix, targets [3,2,4,5,6,4], lambda 0.1, alpha 0.5, iterations 200 journaling
 * lambda:0.100000|weights:1.296345,0.834659,0.481515|error:0.435313
 * and samples 6; query probe 1 returns lambda 0.100000 exact (bad
 * matrix, bad targets, bad lambda, bad alpha, bad iterations, bad probe refused; query
 * before configure refused). Status reports the lambda/samples or
 * empty. Config carries matrix/targets/lambda/alpha/iterations/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`elastic-net-configured` / `elastic-net-queried` /
 * `elastic-net-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts elastic-net list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `ElasticNetRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface ElasticNetSpec {
  name?: string;
  op: "configure" | "query" | "status";
  matrix?: number[][];
  targets?: number[];
  lambda?: number;
  alpha?: number;
  iterations?: number;
  probe?: number;
}
export interface ElasticNetResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function elasticNet(
  spec: ElasticNetSpec,
): ElasticNetResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `elasticNet spec ${JSON.stringify(spec)} is invalid — write elasticNet({ op: "configure", matrix: [[1, 0, 2], [0, 1, 1], [2, 1, 0], [1, 2, 1], [3, 0, 1], [0, 2, 2]], targets: [3, 2, 4, 5, 6, 4], lambda: 0.1, alpha: 0.5, iterations: 200 })`,
    );
  }
  return trapAndRefreshBoundLocals("elasticNet", withTrapSite(toJsonValue(spec, "elasticNet arg"), captureTrapSite())) as ElasticNetResult;
}

// ------------------------------------------------------- cox-proportional-hazards
/**
 * CoxProportionalHazards trap (PM sequence 2026-12-24r slice 7): durable named configure/query/status, exact Cox proportional-hazards partial-likelihood Newton fit over configured times+events+covariates+iterations (subjects/coefficients/hazard/loglik journaled, subjects exact, bad times/events/covariates/iterations refused named) so an agent estimates hazard ratios for time-to-failure outcomes, reproducibly with journaled coefficients, hazard ratios and log partial likelihood, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `coxProportionalHazards({name?, op, times?, events?, covariates?, iterations?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 subjects, times/events/covariates as in the workflow, iterations 50 journaling
 * subjects:8.000000|coefficients:1.592997,3.629933|hazard:4.918470,37.710283|loglik:-5.202173
 * and samples 8; query probe 1 returns subjects 8.000000 exact (bad
 * times, bad events, bad covariates, bad iterations, bad probe refused; query
 * before configure refused). Status reports the subjects/samples or
 * empty. Config carries times/events/covariates/iterations/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`cox-proportional-hazards-configured` / `cox-proportional-hazards-queried` /
 * `cox-proportional-hazards-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts cox-proportional-hazards list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `CoxProportionalHazardsRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface CoxProportionalHazardsSpec {
  name?: string;
  op: "configure" | "query" | "status";
  times?: number[];
  events?: number[];
  covariates?: number[][];
  iterations?: number;
  probe?: number;
}
export interface CoxProportionalHazardsResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function coxProportionalHazards(
  spec: CoxProportionalHazardsSpec,
): CoxProportionalHazardsResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `coxProportionalHazards spec ${JSON.stringify(spec)} is invalid — write coxProportionalHazards({ op: "configure", times: [5, 8, 3, 12, 7, 20, 4, 15], events: [1, 1, 1, 0, 1, 0, 1, 1], covariates: [[1, 0.5], [0, 1.2], [1, 1.8], [0, 0.3], [0, 0.9], [1, 0.1], [0, 2.1], [1, 0.7]], iterations: 50 })`,
    );
  }
  return trapAndRefreshBoundLocals("coxProportionalHazards", withTrapSite(toJsonValue(spec, "coxProportionalHazards arg"), captureTrapSite())) as CoxProportionalHazardsResult;
}

// ------------------------------------------------------- metropolis-hastings
/**
 * MetropolisHastings trap (PM sequence 2026-12-24s slice 1): durable named configure/query/status, exact Metropolis-Hastings MCMC (Gaussian-mixture target, seeded random-walk proposals, burn-in) over configured means+sds+weights+proposal+iterations+seed (draws/accepted/mean/sd journaled, draws exact, bad means/sds/weights/proposal/iterations/seed refused named) so an agent estimates posterior expectations from a mixture target, reproducibly with journaled accepted rate, posterior mean and standard deviation, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `metropolisHastings({name?, op, means?, sds?, weights?, proposal?, iterations?, seed?, probe?})`
 * with op "configure" | "query" | "status". Configure the 2-component mixture, means/sds/weights as in the workflow, proposal 1.2, iterations 4000, seed 42 journaling
 * draws:4000.000000|accepted:0.642750|mean:0.766670|sd:2.671137
 * and samples 4000; query probe 1 returns draws 4000.000000 exact (bad
 * means, sds, weights, proposal, iterations, seed, bad probe refused; query
 * before configure refused). Status reports the draws/samples or
 * empty. Config carries means/sds/weights/proposal/iterations/seed/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`metropolis-hastings-configured` / `metropolis-hastings-queried` /
 * `metropolis-hastings-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts metropolis-hastings list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `MetropolisHastingsRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface MetropolisHastingsSpec {
  name?: string;
  op: "configure" | "query" | "status";
  means?: number[];
  sds?: number[];
  weights?: number[];
  proposal?: number;
  iterations?: number;
  seed?: number;
  probe?: number;
}
export interface MetropolisHastingsResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function metropolisHastings(
  spec: MetropolisHastingsSpec,
): MetropolisHastingsResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `metropolisHastings spec ${JSON.stringify(spec)} is invalid — write metropolisHastings({ op: "configure", means: [-2, 3], sds: [0.7, 1.1], weights: [0.4, 0.6], proposal: 1.2, iterations: 4000, seed: 42 })`,
    );
  }
  return trapAndRefreshBoundLocals("metropolisHastings", withTrapSite(toJsonValue(spec, "metropolisHastings arg"), captureTrapSite())) as MetropolisHastingsResult;
}

// ------------------------------------------------------- multidimensional-scaling
/**
 * MultidimensionalScaling trap (PM sequence 2026-12-24s slice 2): durable named configure/query/status, exact classical multidimensional scaling (double-centered distances, Jacobi eigendecomposition) over configured points+dimensions (dimensions/eigenvalues/stress/embedding journaled, dimensions exact, bad points/dimensions refused named) so an agent embeds dissimilarity structure in low dimensions, reproducibly with journaled eigenvalues, stress and embedding coordinates, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `multidimensionalScaling({name?, op, points?, dimensions?, probe?})`
 * with op "configure" | "query" | "status". Configure the 6 points as in the workflow, dimensions 2 journaling
 * dimensions:2.000000|eigenvalues:10.730973,5.524858|stress:0.029413|embedding:-1.749939,-0.517758/-1.201847,0.342187/-0.542660,-1.062770/1.131887,0.199073/0.217496,1.829318/2.145064,-0.790050
 * and samples 6; query probe 1 returns dimensions 2.000000 exact (bad
 * points, dimensions, bad probe refused; query
 * before configure refused). Status reports the dimensions/samples or
 * empty. Config carries points/dimensions/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`multidimensional-scaling-configured` / `multidimensional-scaling-queried` /
 * `multidimensional-scaling-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts multidimensional-scaling list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `MultidimensionalScalingRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface MultidimensionalScalingSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  dimensions?: number;
  probe?: number;
}
export interface MultidimensionalScalingResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function multidimensionalScaling(
  spec: MultidimensionalScalingSpec,
): MultidimensionalScalingResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `multidimensionalScaling spec ${JSON.stringify(spec)} is invalid — write multidimensionalScaling({ op: "configure", points: [[0, 0, 0], [1, 0, 0.2], [0.2, 1.5, 0], [2, 2, 1], [3, 0.5, 0.5], [1.5, 3, 2]], dimensions: 2 })`,
    );
  }
  return trapAndRefreshBoundLocals("multidimensionalScaling", withTrapSite(toJsonValue(spec, "multidimensionalScaling arg"), captureTrapSite())) as MultidimensionalScalingResult;
}

// ------------------------------------------------------- quantile-regression
/**
 * QuantileRegression trap (PM sequence 2026-12-24s slice 3): durable named configure/query/status, exact quantile regression (pinball loss, iteratively reweighted least squares) over configured matrix+targets+tau+iterations (tau/weights/loss journaled, tau exact, bad matrix/targets/tau/iterations refused named) so an agent fits conditional-quantile weights robust to outliers, reproducibly with journaled weights and mean pinball loss, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `quantileRegression({name?, op, matrix?, targets?, tau?, iterations?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8 rows, matrix/targets as in the workflow, tau 0.9, iterations 100 journaling
 * tau:0.900000|weights:1.099967,1.200000|loss:0.061255
 * and samples 8; query probe 1 returns tau 0.900000 exact (bad
 * matrix, targets, tau, iterations, bad probe refused; query
 * before configure refused). Status reports the tau/samples or
 * empty. Config carries matrix/targets/tau/iterations/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`quantile-regression-configured` / `quantile-regression-queried` /
 * `quantile-regression-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts quantile-regression list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `QuantileRegressionRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface QuantileRegressionSpec {
  name?: string;
  op: "configure" | "query" | "status";
  matrix?: number[][];
  targets?: number[];
  tau?: number;
  iterations?: number;
  probe?: number;
}
export interface QuantileRegressionResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function quantileRegression(
  spec: QuantileRegressionSpec,
): QuantileRegressionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `quantileRegression spec ${JSON.stringify(spec)} is invalid — write quantileRegression({ op: "configure", matrix: [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7]], targets: [1.1, 2.0, 2.9, 4.2, 4.8, 6.1, 6.9, 9.5], tau: 0.9, iterations: 100 })`,
    );
  }
  return trapAndRefreshBoundLocals("quantileRegression", withTrapSite(toJsonValue(spec, "quantileRegression arg"), captureTrapSite())) as QuantileRegressionResult;
}

// ------------------------------------------------------- monte-carlo-tree-search
/**
 * MonteCarloTreeSearch trap (PM sequence 2026-12-24s slice 4): durable named configure/query/status, exact UCT Monte Carlo tree search (seeded rollouts) over configured children+values+exploration+iterations+seed (iterations/best/visits/values journaled, iterations exact, bad children/values/exploration/iterations/seed refused named) so an agent picks the best planning move from a game tree, reproducibly with journaled best move, root-child visits and mean values, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `monteCarloTreeSearch({name?, op, children?, values?, exploration?, iterations?, seed?, probe?})`
 * with op "configure" | "query" | "status". Configure the 13-node tree, children/values as in the workflow, exploration 1.4, iterations 500, seed 7 journaling
 * iterations:500.000000|best:1.000000|visits:382.000000,89.000000,29.000000|values:0.841885,0.647753,0.363793
 * and samples 13; query probe 1 returns iterations 500.000000 exact (bad
 * children, values, exploration, iterations, seed, bad probe refused; query
 * before configure refused). Status reports the iterations/samples or
 * empty. Config carries children/values/exploration/iterations/seed/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`monte-carlo-tree-search-configured` / `monte-carlo-tree-search-queried` /
 * `monte-carlo-tree-search-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts monte-carlo-tree-search list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `MonteCarloTreeSearchRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface MonteCarloTreeSearchSpec {
  name?: string;
  op: "configure" | "query" | "status";
  children?: number[][];
  values?: number[];
  exploration?: number;
  iterations?: number;
  seed?: number;
  probe?: number;
}
export interface MonteCarloTreeSearchResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function monteCarloTreeSearch(
  spec: MonteCarloTreeSearchSpec,
): MonteCarloTreeSearchResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `monteCarloTreeSearch spec ${JSON.stringify(spec)} is invalid — write monteCarloTreeSearch({ op: "configure", children: [[1, 2, 3], [4, 5], [6, 7], [8, 9], [10, 11], [], [], [12], [], [], [], [], []], values: [0, 0, 0, 0, 0, 0.3, 0.55, 0, 0.2, 0.45, 0.9, 0.1, 0.7], exploration: 1.4, iterations: 500, seed: 7 })`,
    );
  }
  return trapAndRefreshBoundLocals("monteCarloTreeSearch", withTrapSite(toJsonValue(spec, "monteCarloTreeSearch arg"), captureTrapSite())) as MonteCarloTreeSearchResult;
}

// ------------------------------------------------------- bayesian-optimization
/**
 * BayesianOptimization trap (PM sequence 2026-12-24s slice 5): durable named configure/query/status, exact Bayesian optimization (GP posterior, expected-improvement acquisition) over configured candidates+values+observed+lengthscale+iterations (iterations/best/bestvalue/chosen journaled, iterations exact, bad candidates/values/observed/lengthscale/iterations refused named) so an agent chooses the next expensive evaluation, reproducibly with journaled best candidate, best value and chosen sequence, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `bayesianOptimization({name?, op, candidates?, values?, observed?, lengthscale?, iterations?, probe?})`
 * with op "configure" | "query" | "status". Configure the 11 candidates, candidates/values/observed as in the workflow, lengthscale 1, iterations 4 journaling
 * iterations:4.000000|best:4.000000|bestvalue:2.200000|chosen:8.000000,7.000000,2.000000,9.000000
 * and samples 11; query probe 1 returns iterations 4.000000 exact (bad
 * candidates, values, observed, lengthscale, iterations, bad probe refused; query
 * before configure refused). Status reports the iterations/samples or
 * empty. Config carries candidates/values/observed/lengthscale/iterations/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`bayesian-optimization-configured` / `bayesian-optimization-queried` /
 * `bayesian-optimization-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts bayesian-optimization list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `BayesianOptimizationRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface BayesianOptimizationSpec {
  name?: string;
  op: "configure" | "query" | "status";
  candidates?: number[];
  values?: number[];
  observed?: number[];
  lengthscale?: number;
  iterations?: number;
  probe?: number;
}
export interface BayesianOptimizationResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function bayesianOptimization(
  spec: BayesianOptimizationSpec,
): BayesianOptimizationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `bayesianOptimization spec ${JSON.stringify(spec)} is invalid — write bayesianOptimization({ op: "configure", candidates: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], values: [0.2, 0.5, 0.9, 1.4, 1.1, 0.6, 0.8, 1.6, 2.2, 1.5, 0.7], observed: [0, 5, 10], lengthscale: 1, iterations: 4 })`,
    );
  }
  return trapAndRefreshBoundLocals("bayesianOptimization", withTrapSite(toJsonValue(spec, "bayesianOptimization arg"), captureTrapSite())) as BayesianOptimizationResult;
}

// ------------------------------------------------------- kolmogorov-smirnov
/**
 * KolmogorovSmirnov trap (PM sequence 2026-12-24s slice 6): durable named configure/query/status, exact two-sample Kolmogorov-Smirnov test (ECDF statistic, asymptotic p-value) over configured sampleA+sampleB (sizes/statistic/pvalue/critical journaled, sizes exact, bad sampleA/sampleB refused named) so an agent tests whether two outcome distributions differ, reproducibly with journaled statistic, p-value and critical value, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `kolmogorovSmirnov({name?, op, sampleA?, sampleB?, probe?})`
 * with op "configure" | "query" | "status". Configure the 8+9 samples, sampleA/sampleB as in the workflow journaling
 * sizes:8.000000,9.000000|statistic:0.666667|pvalue:0.023923|critical:0.659869
 * and samples 17; query probe 1 returns sizes 8.000000 exact (bad
 * sampleA, sampleB, bad probe refused; query
 * before configure refused). Status reports the sizes/samples or
 * empty. Config carries sampleA/sampleB/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`kolmogorov-smirnov-configured` / `kolmogorov-smirnov-queried` /
 * `kolmogorov-smirnov-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts kolmogorov-smirnov list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `KolmogorovSmirnovRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface KolmogorovSmirnovSpec {
  name?: string;
  op: "configure" | "query" | "status";
  sampleA?: number[];
  sampleB?: number[];
  probe?: number;
}
export interface KolmogorovSmirnovResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function kolmogorovSmirnov(
  spec: KolmogorovSmirnovSpec,
): KolmogorovSmirnovResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `kolmogorovSmirnov spec ${JSON.stringify(spec)} is invalid — write kolmogorovSmirnov({ op: "configure", sampleA: [1.2, 2.3, 1.8, 2.9, 3.1, 2.2, 1.5, 2.7], sampleB: [2.8, 3.4, 3.0, 3.9, 2.6, 3.3, 4.1, 3.6, 3.2] })`,
    );
  }
  return trapAndRefreshBoundLocals("kolmogorovSmirnov", withTrapSite(toJsonValue(spec, "kolmogorovSmirnov arg"), captureTrapSite())) as KolmogorovSmirnovResult;
}

// ------------------------------------------------------- word2vec
/**
 * Word2vec trap (PM sequence 2026-12-24s slice 7): durable named configure/query/status, exact word2vec skip-gram negative sampling (seeded SGD) over configured corpus+window+dimensions+negatives+iterations+seed (vocabulary/loss/norm/similarity journaled, vocabulary exact, bad corpus/window/dimensions/negatives/iterations/seed refused named) so an agent learns token embeddings from a corpus, reproducibly with journaled mean loss, embedding norm and nearest-neighbor similarity, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `word2vec({name?, op, corpus?, window?, dimensions?, negatives?, iterations?, seed?, probe?})`
 * with op "configure" | "query" | "status". Configure the 24-token corpus as in the workflow, window 2, dimensions 4, negatives 3, iterations 100, seed 11 journaling
 * vocabulary:6.000000|loss:0.587671|norm:1.385932|similarity:0.853137
 * and samples 24; query probe 1 returns vocabulary 6.000000 exact (bad
 * corpus, window, dimensions, negatives, iterations, seed, bad probe refused; query
 * before configure refused). Status reports the vocabulary/samples or
 * empty. Config carries corpus/window/dimensions/negatives/iterations/seed/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`word2vec-configured` / `word2vec-queried` /
 * `word2vec-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts word2vec list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `Word2vecRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface Word2vecSpec {
  name?: string;
  op: "configure" | "query" | "status";
  corpus?: string[];
  window?: number;
  dimensions?: number;
  negatives?: number;
  iterations?: number;
  seed?: number;
  probe?: number;
}
export interface Word2vecResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function word2vec(
  spec: Word2vecSpec,
): Word2vecResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `word2vec spec ${JSON.stringify(spec)} is invalid — write word2vec({ op: "configure", corpus: ["king", "queen", "man", "woman", "king", "royal", "queen", "royal", "man", "king", "woman", "queen", "royal", "crown", "king", "crown", "queen", "crown", "man", "woman", "royal", "crown", "king", "queen"], window: 2, dimensions: 4, negatives: 3, iterations: 100, seed: 11 })`,
    );
  }
  return trapAndRefreshBoundLocals("word2vec", withTrapSite(toJsonValue(spec, "word2vec arg"), captureTrapSite())) as Word2vecResult;
}

// ------------------------------------------------------- fisher-exact
/**
 * Fisher exact trap (PM sequence 2026-12-24t slice 1): durable named configure/query/status, exact Fisher exact test (hypergeometric recurrence, two-sided p-value, odds and risk ratios) over configured a+b+c+d (total/oddsratio/pvalue/riskratio journaled, total exact, bad a/b/c/d refused named) so an agent tests whether a 2x2 outcome table shows association, reproducibly with journaled odds ratio, p-value and risk ratio, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `fisherExact({name?, op, a?, b?, c?, d?, probe?})`
 * with op "configure" | "query" | "status". Configure a 8, b 2, c 1, d 9 journaling
 * total:20.000000|oddsratio:36.000000|pvalue:0.005477|riskratio:8.000000
 * and samples=20; query probe 1 returns total 20.000000 exact (bad
 * a, b, c, d, bad probe refused; query
 * before configure refused). Status reports the total/samples or
 * empty. Config carries a/b/c/d/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`fisher-exact-configured` / `fisher-exact-queried` /
 * `fisher-exact-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts fisher-exact list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `FisherExactRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface FisherExactSpec {
  name?: string;
  op: "configure" | "query" | "status";
  a?: number;
  b?: number;
  c?: number;
  d?: number;
  probe?: number;
}
export interface FisherExactResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function fisherExact(
  spec: FisherExactSpec,
): FisherExactResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `fisherExact spec ${JSON.stringify(spec)} is invalid — write fisherExact({ op: "configure", a: 8, b: 2, c: 1, d: 9 })`,
    );
  }
  return trapAndRefreshBoundLocals("fisherExact", withTrapSite(toJsonValue(spec, "fisherExact arg"), captureTrapSite())) as FisherExactResult;
}

// ------------------------------------------------------- one-way-anova
/**
 * One-way ANOVA trap (PM sequence 2026-12-24t slice 2): durable named configure/query/status, exact one-way ANOVA (F statistic, incomplete-beta p-value, eta-squared) over configured groups+alpha (groups/f/pvalue/eta/significant journaled, groups exact, bad groups/alpha refused named) so an agent tests whether group outcome means differ, reproducibly with journaled F statistic, p-value and eta-squared, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `oneWayAnova({name?, op, groups?, alpha?, probe?})`
 * with op "configure" | "query" | "status". Configure groups [[5, 6, 7, 6], [8, 9, 8, 10], [4, 5, 4, 5]], alpha 0.05 journaling
 * groups:3.000000|f:29.086957|pvalue:0.000118|eta:0.866019|significant:1.000000
 * and samples=12; query probe 1 returns groups 3.000000 exact (bad
 * groups, alpha, bad probe refused; query
 * before configure refused). Status reports the groups/samples or
 * empty. Config carries groups/alpha/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`one-way-anova-configured` / `one-way-anova-queried` /
 * `one-way-anova-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts one-way-anova list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `OneWayAnovaRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface OneWayAnovaSpec {
  name?: string;
  op: "configure" | "query" | "status";
  groups?: number[][];
  alpha?: number;
  probe?: number;
}
export interface OneWayAnovaResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function oneWayAnova(
  spec: OneWayAnovaSpec,
): OneWayAnovaResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `oneWayAnova spec ${JSON.stringify(spec)} is invalid — write oneWayAnova({ op: "configure", groups: [[5, 6, 7, 6], [8, 9, 8, 10], [4, 5, 4, 5]], alpha: 0.05 })`,
    );
  }
  return trapAndRefreshBoundLocals("oneWayAnova", withTrapSite(toJsonValue(spec, "oneWayAnova arg"), captureTrapSite())) as OneWayAnovaResult;
}

// ------------------------------------------------------- quadratic-discriminant-analysis
/**
 * Quadratic discriminant analysis trap (PM sequence 2026-12-24t slice 3): durable named configure/query/status, exact quadratic discriminant analysis (per-class Gaussian covariance, log-determinant and Mahalanobis scores) over configured points+labels+target+regularization (classes/predicted/margin/score journaled, classes exact, bad points/labels/target/regularization refused named) so an agent classifies a target with class-specific covariance, reproducibly with journaled predicted label, margin and score, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `quadraticDiscriminantAnalysis({name?, op, points?, labels?, target?, regularization?, probe?})`
 * with op "configure" | "query" | "status". Configure the 10 points as in the workflow, labels [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], target [1, 2], regularization 0.1 journaling
 * classes:2.000000|predicted:0.000000|margin:26.666667|score:-3.655841
 * and samples=10; query probe 1 returns classes 2.000000 exact (bad
 * points, labels, target, regularization, bad probe refused; query
 * before configure refused). Status reports the classes/samples or
 * empty. Config carries points/labels/target/regularization/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`quadratic-discriminant-analysis-configured` / `quadratic-discriminant-analysis-queried` /
 * `quadratic-discriminant-analysis-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts quadratic-discriminant-analysis list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `QuadraticDiscriminantAnalysisRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface QuadraticDiscriminantAnalysisSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  labels?: number[];
  target?: number[];
  regularization?: number;
  probe?: number;
}
export interface QuadraticDiscriminantAnalysisResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function quadraticDiscriminantAnalysis(
  spec: QuadraticDiscriminantAnalysisSpec,
): QuadraticDiscriminantAnalysisResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `quadraticDiscriminantAnalysis spec ${JSON.stringify(spec)} is invalid — write quadraticDiscriminantAnalysis({ op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [4, 4], [4, 5], [5, 4], [5, 5], [4.5, 4.5]], labels: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], target: [1, 2], regularization: 0.1 })`,
    );
  }
  return trapAndRefreshBoundLocals("quadraticDiscriminantAnalysis", withTrapSite(toJsonValue(spec, "quadraticDiscriminantAnalysis arg"), captureTrapSite())) as QuadraticDiscriminantAnalysisResult;
}

// ------------------------------------------------------- matrix-completion
/**
 * Matrix completion trap (PM sequence 2026-12-24t slice 4): durable named configure/query/status, exact matrix completion (seeded factor init, ridge-regularized alternating least squares) over configured ratings+rank+lambda+iterations+seed (observed/rmse/mean/norm journaled, observed exact, bad ratings/rank/lambda/iterations/seed refused named) so an agent fills missing rating or score entries, reproducibly with journaled reconstruction RMSE, missing-entry mean and factor norm, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `matrixCompletion({name?, op, ratings?, rank?, lambda?, iterations?, seed?, probe?})`
 * with op "configure" | "query" | "status". Configure ratings [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], rank 2, lambda 0.1, iterations 50, seed 7 journaling
 * observed:14.000000|rmse:0.108749|mean:3.160490|norm:6.263246
 * and samples=14; query probe 1 returns observed 14.000000 exact (bad
 * ratings, rank, lambda, iterations, seed, bad probe refused; query
 * before configure refused). Status reports the observed/samples or
 * empty. Config carries ratings/rank/lambda/iterations/seed/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`matrix-completion-configured` / `matrix-completion-queried` /
 * `matrix-completion-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts matrix-completion list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `MatrixCompletionRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface MatrixCompletionSpec {
  name?: string;
  op: "configure" | "query" | "status";
  ratings?: number[][];
  rank?: number;
  lambda?: number;
  iterations?: number;
  seed?: number;
  probe?: number;
}
export interface MatrixCompletionResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function matrixCompletion(
  spec: MatrixCompletionSpec,
): MatrixCompletionResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `matrixCompletion spec ${JSON.stringify(spec)} is invalid — write matrixCompletion({ op: "configure", ratings: [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], rank: 2, lambda: 0.1, iterations: 50, seed: 7 })`,
    );
  }
  return trapAndRefreshBoundLocals("matrixCompletion", withTrapSite(toJsonValue(spec, "matrixCompletion arg"), captureTrapSite())) as MatrixCompletionResult;
}

// ------------------------------------------------------- label-propagation
/**
 * Label propagation trap (PM sequence 2026-12-24t slice 5): durable named configure/query/status, exact graph label propagation (row-normalized adjacency, clamped soft labels) over configured adjacency+labels+alpha+iterations (nodes/labeled/confidence/entropy/predictions journaled, nodes exact, bad adjacency/labels/alpha/iterations refused named) so an agent spreads known labels over a dependency graph, reproducibly with journaled confidence, entropy and predicted labels, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `labelPropagation({name?, op, adjacency?, labels?, alpha?, iterations?, probe?})`
 * with op "configure" | "query" | "status". Configure the 6-node adjacency as in the workflow, labels [0, -1, -1, 1, -1, -1], alpha 0.8, iterations 50 journaling
 * nodes:6.000000|labeled:2.000000|confidence:0.718351|entropy:0.548263|predictions:0.000000,0.000000,1.000000,1.000000
 * and samples=6; query probe 1 returns nodes 6.000000 exact (bad
 * adjacency, labels, alpha, iterations, bad probe refused; query
 * before configure refused). Status reports the nodes/samples or
 * empty. Config carries adjacency/labels/alpha/iterations/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`label-propagation-configured` / `label-propagation-queried` /
 * `label-propagation-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts label-propagation list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `LabelPropagationRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface LabelPropagationSpec {
  name?: string;
  op: "configure" | "query" | "status";
  adjacency?: number[][];
  labels?: number[];
  alpha?: number;
  iterations?: number;
  probe?: number;
}
export interface LabelPropagationResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function labelPropagation(
  spec: LabelPropagationSpec,
): LabelPropagationResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `labelPropagation spec ${JSON.stringify(spec)} is invalid — write labelPropagation({ op: "configure", adjacency: [[0, 1, 1, 0, 0, 0], [1, 0, 1, 0, 0, 0], [1, 1, 0, 1, 0, 0], [0, 0, 1, 0, 1, 1], [0, 0, 0, 1, 0, 1], [0, 0, 0, 1, 1, 0]], labels: [0, -1, -1, 1, -1, -1], alpha: 0.8, iterations: 50 })`,
    );
  }
  return trapAndRefreshBoundLocals("labelPropagation", withTrapSite(toJsonValue(spec, "labelPropagation arg"), captureTrapSite())) as LabelPropagationResult;
}

// ------------------------------------------------------- cma-es
/**
 * CMA-ES trap (PM sequence 2026-12-24t slice 6): durable named configure/query/status, exact sep-CMA-ES (diagonal covariance, weighted recombination, evolution paths, seeded) over configured weights+mean+sigma+population+iterations+seed (dimensions/best/objective/sigma journaled, dimensions exact, bad weights/mean/sigma/population/iterations/seed refused named) so an agent optimizes a weighted quadratic objective, reproducibly from a seed with journaled best objective, mean objective and step size, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `cmaEs({name?, op, weights?, mean?, sigma?, population?, iterations?, seed?, probe?})`
 * with op "configure" | "query" | "status". Configure weights [1, 10, 100], mean [3, -2, 1], sigma 0.5, population 12, iterations 20, seed 5 journaling
 * dimensions:3.000000|best:0.077074|objective:0.035872|sigma:0.316456
 * and samples=240; query probe 1 returns dimensions 3.000000 exact (bad
 * weights, mean, sigma, population, iterations, seed, bad probe refused; query
 * before configure refused). Status reports the dimensions/samples or
 * empty. Config carries weights/mean/sigma/population/iterations/seed/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`cma-es-configured` / `cma-es-queried` /
 * `cma-es-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts cma-es list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `CmaEsRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface CmaEsSpec {
  name?: string;
  op: "configure" | "query" | "status";
  weights?: number[];
  mean?: number[];
  sigma?: number;
  population?: number;
  iterations?: number;
  seed?: number;
  probe?: number;
}
export interface CmaEsResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function cmaEs(
  spec: CmaEsSpec,
): CmaEsResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `cmaEs spec ${JSON.stringify(spec)} is invalid — write cmaEs({ op: "configure", weights: [1, 10, 100], mean: [3, -2, 1], sigma: 0.5, population: 12, iterations: 20, seed: 5 })`,
    );
  }
  return trapAndRefreshBoundLocals("cmaEs", withTrapSite(toJsonValue(spec, "cmaEs arg"), captureTrapSite())) as CmaEsResult;
}

// ------------------------------------------------------- smote
/**
 * SMOTE trap (PM sequence 2026-12-24t slice 7): durable named configure/query/status, exact SMOTE oversampling (seeded minority kNN interpolation) over configured points+labels+neighbors+count+seed (minority/synthetic/distance/balance journaled, minority exact, bad points/labels/neighbors/count/seed refused named) so an agent balances imbalanced outcome classes, reproducibly from a seed with journaled synthetic count, mean interpolation distance and class balance, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `smote({name?, op, points?, labels?, neighbors?, count?, seed?, probe?})`
 * with op "configure" | "query" | "status". Configure the 10 points as in the workflow, labels [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], neighbors 2, count 4, seed 3 journaling
 * minority:4.000000|synthetic:4.000000|distance:0.189143|balance:1.333333
 * and samples=10; query probe 1 returns minority 4.000000 exact (bad
 * points, labels, neighbors, count, seed, bad probe refused; query
 * before configure refused). Status reports the minority/samples or
 * empty. Config carries points/labels/neighbors/count/seed/result/samples=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`smote-configured` / `smote-queried` /
 * `smote-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts smote list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `SmoteRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface SmoteSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  labels?: number[];
  neighbors?: number;
  count?: number;
  seed?: number;
  probe?: number;
}
export interface SmoteResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function smote(
  spec: SmoteSpec,
): SmoteResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `smote spec ${JSON.stringify(spec)} is invalid — write smote({ op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [5, 5], [5, 6], [6, 5], [6, 6]], labels: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], neighbors: 2, count: 4, seed: 3 })`,
    );
  }
  return trapAndRefreshBoundLocals("smote", withTrapSite(toJsonValue(spec, "smote arg"), captureTrapSite())) as SmoteResult;
}

// ------------------------------------------------------- student-t-test
/**
 * Student t-test trap (PM sequence 2026-12-24u slice 1): durable named configure/query/status, exact pooled two-sample Student t-test (t statistic, degrees of freedom, mean difference, incomplete-beta p-value) over configured first+second+alpha (observations/statistic/degrees/difference/pvalue/significant journaled, observations exact, bad first/second/alpha refused named) so an agent tests whether two strategy outcome means differ, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `studentTTest({name?, op, first?, second?, alpha?, probe?})`
 * with op "configure" | "query" | "status". Configure first: [2, 4, 4, 6, 8], second: [1, 2, 3, 4, 5], alpha: 0.05 journaling
 * observations:10.000000|statistic:1.450481|degrees:8.000000|difference:1.800000|pvalue:0.184974|significant:0.000000
 * and groups=2; query probe 1 returns observations 10.000000 exact (bad
 * first, second, alpha, bad probe refused; query
 * before configure refused). Status reports the observations/groups or
 * empty. Config carries first/second/alpha/result/groups=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`student-t-test-configured` / `student-t-test-queried` /
 * `student-t-test-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts student-t-test list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `StudentTTestRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface StudentTTestSpec {
  name?: string;
  op: "configure" | "query" | "status";
  first?: number[];
  second?: number[];
  alpha?: number;
  probe?: number;
}
export interface StudentTTestResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function studentTTest(
  spec: StudentTTestSpec,
): StudentTTestResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `studentTTest spec ${JSON.stringify(spec)} is invalid — write studentTTest({ op: "configure", first: [2, 4, 4, 6, 8], second: [1, 2, 3, 4, 5], alpha: 0.05 })`,
    );
  }
  return trapAndRefreshBoundLocals("studentTTest", withTrapSite(toJsonValue(spec, "studentTTest arg"), captureTrapSite())) as StudentTTestResult;
}

// ------------------------------------------------------- kruskal-wallis
/**
 * Kruskal-Wallis trap (PM sequence 2026-12-24u slice 2): durable named configure/query/status, exact Kruskal-Wallis H test (average ranks, tie correction, chi-square p-value) over configured groups+alpha (observations/statistic/degrees/pvalue/correction/significant journaled, observations exact, bad groups/alpha refused named) so an agent compares 3+ outcome groups without assuming normality, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `kruskalWallis({name?, op, groups?, alpha?, probe?})`
 * with op "configure" | "query" | "status". Configure groups: [[1, 2, 2], [4, 5, 6], [7, 8, 10]], alpha: 0.05 journaling
 * observations:9.000000|statistic:7.260504|degrees:2.000000|pvalue:0.026510|correction:0.991667|significant:1.000000
 * and groups=3; query probe 1 returns observations 9.000000 exact (bad
 * groups, alpha, bad probe refused; query
 * before configure refused). Status reports the observations/groups or
 * empty. Config carries groups/alpha/result/groups=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`kruskal-wallis-configured` / `kruskal-wallis-queried` /
 * `kruskal-wallis-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts kruskal-wallis list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `KruskalWallisRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface KruskalWallisSpec {
  name?: string;
  op: "configure" | "query" | "status";
  groups?: number[][];
  alpha?: number;
  probe?: number;
}
export interface KruskalWallisResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function kruskalWallis(
  spec: KruskalWallisSpec,
): KruskalWallisResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `kruskalWallis spec ${JSON.stringify(spec)} is invalid — write kruskalWallis({ op: "configure", groups: [[1, 2, 2], [4, 5, 6], [7, 8, 10]], alpha: 0.05 })`,
    );
  }
  return trapAndRefreshBoundLocals("kruskalWallis", withTrapSite(toJsonValue(spec, "kruskalWallis arg"), captureTrapSite())) as KruskalWallisResult;
}

// ------------------------------------------------------- friedman-test
/**
 * Friedman test trap (PM sequence 2026-12-24u slice 3): durable named configure/query/status, exact Friedman test (within-block ranks, tie correction, chi-square p-value) over configured blocks+alpha (blocks/statistic/degrees/pvalue/significant journaled, blocks exact, bad blocks/alpha refused named) so an agent compares treatments across matched blocks, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `friedmanTest({name?, op, blocks?, alpha?, probe?})`
 * with op "configure" | "query" | "status". Configure blocks: [[1, 2, 3], [2, 3, 4], [1, 3, 2], [3, 4, 5]], alpha: 0.05 journaling
 * blocks:4.000000|statistic:6.500000|degrees:2.000000|pvalue:0.038774|significant:1.000000
 * and treatments=3; query probe 1 returns blocks 4.000000 exact (bad
 * blocks, alpha, bad probe refused; query
 * before configure refused). Status reports the blocks/treatments or
 * empty. Config carries blocks/alpha/result/treatments=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`friedman-test-configured` / `friedman-test-queried` /
 * `friedman-test-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts friedman-test list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `FriedmanTestRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface FriedmanTestSpec {
  name?: string;
  op: "configure" | "query" | "status";
  blocks?: number[][];
  alpha?: number;
  probe?: number;
}
export interface FriedmanTestResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function friedmanTest(
  spec: FriedmanTestSpec,
): FriedmanTestResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `friedmanTest spec ${JSON.stringify(spec)} is invalid — write friedmanTest({ op: "configure", blocks: [[1, 2, 3], [2, 3, 4], [1, 3, 2], [3, 4, 5]], alpha: 0.05 })`,
    );
  }
  return trapAndRefreshBoundLocals("friedmanTest", withTrapSite(toJsonValue(spec, "friedmanTest arg"), captureTrapSite())) as FriedmanTestResult;
}

// ------------------------------------------------------- mcnemar-test
/**
 * McNemar test trap (PM sequence 2026-12-24u slice 4): durable named configure/query/status, exact McNemar test (discordant pairs, chi-square p-value, odds ratio) over configured table+alpha (pairs/statistic/degrees/pvalue/odds/significant journaled, pairs exact, bad table/alpha refused named) so an agent tests paired before/after outcome change, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `mcnemarTest({name?, op, table?, alpha?, probe?})`
 * with op "configure" | "query" | "status". Configure table: [[20, 5], [2, 13]], alpha: 0.05 journaling
 * pairs:40.000000|statistic:1.285714|degrees:1.000000|pvalue:0.256839|odds:2.500000|significant:0.000000
 * and discordant=7; query probe 1 returns pairs 40.000000 exact (bad
 * table, alpha, bad probe refused; query
 * before configure refused). Status reports the pairs/discordant or
 * empty. Config carries table/alpha/result/discordant=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`mcnemar-test-configured` / `mcnemar-test-queried` /
 * `mcnemar-test-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts mcnemar-test list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `McnemarTestRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface McnemarTestSpec {
  name?: string;
  op: "configure" | "query" | "status";
  table?: number[][];
  alpha?: number;
  probe?: number;
}
export interface McnemarTestResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function mcnemarTest(
  spec: McnemarTestSpec,
): McnemarTestResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `mcnemarTest spec ${JSON.stringify(spec)} is invalid — write mcnemarTest({ op: "configure", table: [[20, 5], [2, 13]], alpha: 0.05 })`,
    );
  }
  return trapAndRefreshBoundLocals("mcnemarTest", withTrapSite(toJsonValue(spec, "mcnemarTest arg"), captureTrapSite())) as McnemarTestResult;
}

// ------------------------------------------------------- cochran-q
/**
 * Cochran Q test trap (PM sequence 2026-12-24u slice 5): durable named configure/query/status, exact Cochran Q test (binary matched blocks, chi-square p-value) over configured blocks+alpha (blocks/statistic/degrees/pvalue/significant journaled, blocks exact, bad blocks/alpha refused named) so an agent compares binary outcomes across matched treatments, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `cochranQ({name?, op, blocks?, alpha?, probe?})`
 * with op "configure" | "query" | "status". Configure blocks: [[1, 1, 0], [1, 0, 0], [1, 1, 1], [0, 1, 0], [1, 1, 0], [0, 0, 1]], alpha: 0.05 journaling
 * blocks:6.000000|statistic:1.600000|degrees:2.000000|pvalue:0.449329|significant:0.000000
 * and treatments=3; query probe 1 returns blocks 6.000000 exact (bad
 * blocks, alpha, bad probe refused; query
 * before configure refused). Status reports the blocks/treatments or
 * empty. Config carries blocks/alpha/result/treatments=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`cochran-q-configured` / `cochran-q-queried` /
 * `cochran-q-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts cochran-q list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `CochranQRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface CochranQSpec {
  name?: string;
  op: "configure" | "query" | "status";
  blocks?: number[][];
  alpha?: number;
  probe?: number;
}
export interface CochranQResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function cochranQ(
  spec: CochranQSpec,
): CochranQResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `cochranQ spec ${JSON.stringify(spec)} is invalid — write cochranQ({ op: "configure", blocks: [[1, 1, 0], [1, 0, 0], [1, 1, 1], [0, 1, 0], [1, 1, 0], [0, 0, 1]], alpha: 0.05 })`,
    );
  }
  return trapAndRefreshBoundLocals("cochranQ", withTrapSite(toJsonValue(spec, "cochranQ arg"), captureTrapSite())) as CochranQResult;
}

// ------------------------------------------------------- sign-test
/**
 * sign test trap (PM sequence 2026-12-24u slice 6): durable named configure/query/status, exact sign test (nonzero differences, exact binomial two-sided p-value) over configured differences+alpha (trials/positive/pvalue/proportion/significant journaled, trials exact, bad differences/alpha refused named) so an agent tests median paired change without distributional assumptions, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `signTest({name?, op, differences?, alpha?, probe?})`
 * with op "configure" | "query" | "status". Configure differences: [1, 2, -1, 3, 4, 5, 6, 7, -2, 8, 0], alpha: 0.05 journaling
 * trials:10.000000|positive:8.000000|pvalue:0.109375|proportion:0.800000|significant:0.000000
 * and zeros=1; query probe 1 returns trials 10.000000 exact (bad
 * differences, alpha, bad probe refused; query
 * before configure refused). Status reports the trials/zeros or
 * empty. Config carries differences/alpha/result/zeros=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`sign-test-configured` / `sign-test-queried` /
 * `sign-test-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts sign-test list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `SignTestRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface SignTestSpec {
  name?: string;
  op: "configure" | "query" | "status";
  differences?: number[];
  alpha?: number;
  probe?: number;
}
export interface SignTestResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function signTest(
  spec: SignTestSpec,
): SignTestResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `signTest spec ${JSON.stringify(spec)} is invalid — write signTest({ op: "configure", differences: [1, 2, -1, 3, 4, 5, 6, 7, -2, 8, 0], alpha: 0.05 })`,
    );
  }
  return trapAndRefreshBoundLocals("signTest", withTrapSite(toJsonValue(spec, "signTest arg"), captureTrapSite())) as SignTestResult;
}

// ------------------------------------------------------- runs-test
/**
 * runs test trap (PM sequence 2026-12-24u slice 7): durable named configure/query/status, exact Wald-Wolfowitz runs test (run count, expected runs, z-score, normal p-value) over configured sequence+alpha (observations/runs/expected/zscore/pvalue/significant journaled, observations exact, bad sequence/alpha refused named) so an agent tests whether an outcome sequence is random, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `runsTest({name?, op, sequence?, alpha?, probe?})`
 * with op "configure" | "query" | "status". Configure sequence: [0, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1], alpha: 0.05 journaling
 * observations:12.000000|runs:6.000000|expected:7.000000|zscore:-0.605530|pvalue:0.544827|significant:0.000000
 * and ones=6; query probe 1 returns observations 12.000000 exact (bad
 * sequence, alpha, bad probe refused; query
 * before configure refused). Status reports the observations/ones or
 * empty. Config carries sequence/alpha/result/ones=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`runs-test-configured` / `runs-test-queried` /
 * `runs-test-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts runs-test list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `RunsTestRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface RunsTestSpec {
  name?: string;
  op: "configure" | "query" | "status";
  sequence?: number[];
  alpha?: number;
  probe?: number;
}
export interface RunsTestResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function runsTest(
  spec: RunsTestSpec,
): RunsTestResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `runsTest spec ${JSON.stringify(spec)} is invalid — write runsTest({ op: "configure", sequence: [0, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1], alpha: 0.05 })`,
    );
  }
  return trapAndRefreshBoundLocals("runsTest", withTrapSite(toJsonValue(spec, "runsTest arg"), captureTrapSite())) as RunsTestResult;
}

// ------------------------------------------------------- kernel-ridge
/**
 * kernel ridge regression trap (PM sequence 2026-12-24v slice 1): durable named configure/query/status, exact RBF kernel ridge regression (dual solve by Gaussian elimination, query prediction, fitted RMSE, dual norm) over configured inputs+targets+lambda+gamma+queryX (observations/prediction/rmse/dualnorm journaled, observations exact, bad inputs/targets/lambda/gamma/queryX refused named) so an agent predicts an outcome at a query point from kernel-weighted training outcomes, reproducibly with journaled result values, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `kernelRidge({name?, op, inputs?, targets?, lambda?, gamma?, queryX?, probe?})`
 * with op "configure" | "query" | "status". Configure inputs: [0, 1, 2, 3, 4], targets: [1, 2, 2, 3, 5], lambda: 0.1, gamma: 0.5, queryX: 2.5 journaling
 * observations:5.000000|prediction:2.224997|rmse:0.220766|dualnorm:4.936483
 * and query=2.5; query probe 1 returns observations 5.000000 exact (bad
 * inputs, targets, lambda, gamma, queryX, bad probe refused; query
 * before configure refused). Status reports the observations/query or
 * empty. Config carries inputs/targets/lambda/gamma/queryX/result/query=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`kernel-ridge-configured` / `kernel-ridge-queried` /
 * `kernel-ridge-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts kernel-ridge list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `KernelRidgeRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface KernelRidgeSpec {
  name?: string;
  op: "configure" | "query" | "status";
  inputs?: number[];
  targets?: number[];
  lambda?: number;
  gamma?: number;
  queryX?: number;
  probe?: number;
}
export interface KernelRidgeResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function kernelRidge(
  spec: KernelRidgeSpec,
): KernelRidgeResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `kernelRidge spec ${JSON.stringify(spec)} is invalid — write kernelRidge({ op: "configure", inputs: [0, 1, 2, 3, 4], targets: [1, 2, 2, 3, 5], lambda: 0.1, gamma: 0.5, queryX: 2.5 })`,
    );
  }
  return trapAndRefreshBoundLocals("kernelRidge", withTrapSite(toJsonValue(spec, "kernelRidge arg"), captureTrapSite())) as KernelRidgeResult;
}

// ------------------------------------------------------- ransac
/**
 * RANSAC trap (PM sequence 2026-12-24v slice 2): durable named configure/query/status, exact seeded RANSAC line fit (LCG pair sampling, inlier consensus, OLS refit on inliers) over configured points+threshold+iterations+seed (points/inliers/slope/intercept/rmse journaled, points exact, bad points/threshold/iterations/seed refused named) so an agent fits a robust trend line through outlier-contaminated outcome points, reproducibly with journaled result values, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `ransac({name?, op, points?, threshold?, iterations?, seed?, probe?})`
 * with op "configure" | "query" | "status". Configure points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [2, 20], [4, -10]], threshold: 0.5, iterations: 40, seed: 7 journaling
 * points:8.000000|inliers:6.000000|slope:2.000000|intercept:1.000000|rmse:0.000000
 * and iterations=40; query probe 1 returns points 8.000000 exact (bad
 * points, threshold, iterations, seed, bad probe refused; query
 * before configure refused). Status reports the points/iterations or
 * empty. Config carries points/threshold/iterations/seed/result/iterations=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`ransac-configured` / `ransac-queried` /
 * `ransac-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts ransac list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `RansacRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface RansacSpec {
  name?: string;
  op: "configure" | "query" | "status";
  points?: number[][];
  threshold?: number;
  iterations?: number;
  seed?: number;
  probe?: number;
}
export interface RansacResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function ransac(
  spec: RansacSpec,
): RansacResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `ransac spec ${JSON.stringify(spec)} is invalid — write ransac({ op: "configure", points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [2, 20], [4, -10]], threshold: 0.5, iterations: 40, seed: 7 })`,
    );
  }
  return trapAndRefreshBoundLocals("ransac", withTrapSite(toJsonValue(spec, "ransac arg"), captureTrapSite())) as RansacResult;
}

// ------------------------------------------------------- theil-sen
/**
 * Theil-Sen estimator trap (PM sequence 2026-12-24v slice 3): durable named configure/query/status, exact Theil-Sen robust line fit (median pairwise slope, median intercept, RMSE) over configured inputs+targets (observations/slope/intercept/rmse journaled, observations exact, bad inputs/targets refused named) so an agent estimates a robust trend slope that single outlier outcomes cannot move, reproducibly with journaled result values, reconfigure / query-before-configure refused named,
 * host-owned and journaled.
 * `theilSen({name?, op, inputs?, targets?, probe?})`
 * with op "configure" | "query" | "status". Configure inputs: [0, 1, 2, 3, 4, 5], targets: [1, 3, 4, 7, 9, 20] journaling
 * observations:6.000000|slope:2.000000|intercept:1.000000|rmse:3.696846
 * and pairs=15; query probe 1 returns observations 6.000000 exact (bad
 * inputs, targets, bad probe refused; query
 * before configure refused). Status reports the observations/pairs or
 * empty. Config carries inputs/targets/result/pairs=
 * entries, query history carries query=probeP:label:value entries.
 * Journaled (`theil-sen-configured` / `theil-sen-queried` /
 * `theil-sen-status`), exact across SIGKILL replay, which returns the
 * stored result exactly once per call. Result: `{name, op, status, key,
 * value, items, total, count, changed, config, computations}`.
 * Queryable outside the run: `agentts theil-sen list <runId> [--name
 * NAME] [--json]`. Bad op/fields, the named refusals above, fields on
 * the wrong op, secret-named name/field, unknown fields, and
 * direct-trap garbage refuse named `TheilSenRefusal`, nothing
 * journaled. Host-owned: mock included, identical.
 */
export interface TheilSenSpec {
  name?: string;
  op: "configure" | "query" | "status";
  inputs?: number[];
  targets?: number[];
  probe?: number;
}
export interface TheilSenResult {
  name: string;
  op: "configure" | "query" | "status";
  status: "configured" | "queried" | "status" | "empty";
  key: string | null;
  value: number | null;
  items: string[];
  total: number;
  count: number;
  changed: number;
  config: string[];
  computations: string[];
}
export function theilSen(
  spec: TheilSenSpec,
): TheilSenResult {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error(
      `theilSen spec ${JSON.stringify(spec)} is invalid — write theilSen({ op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 3, 4, 7, 9, 20] })`,
    );
  }
  return trapAndRefreshBoundLocals("theilSen", withTrapSite(toJsonValue(spec, "theilSen arg"), captureTrapSite())) as TheilSenResult;
}

// --------------------------------------------------------------------- job
/**
 * Run a worker agent session.
 *
 * `spec` is the jobspec name — the host resolves it to a jobspec (the
 * jobspec file is part of the frozen copy, so the contract cannot drift
 * mid-run). `input` is the session's input, typed as `Input`.
 *
 * Supply BOTH type arguments explicitly, as concrete named types:
 * `job<ScoreInput, ScoreResult>({ spec: "score", input: { value: 7 } })`.
 * The output type cannot be inferred from the call — there is no
 * inference site for it — so omitting it leaves `Output = unknown` and
 * the host has no output contract to extract. A single type argument
 * fills `Input`, not `Output`. Extra per-job parameters belong inside
 * `input`, not as extra fields here — with TWO sanctioned exceptions:
 * `target` (BRA-211) and `targetName` (BRA-50). The spec shape is
 * `{ spec, input, target?, targetName? }`, which is also exactly
 * the trap arg.
 *
 * `target: "owner"` is a pseudo-name: at dispatch the host resolves
 * it to the run's `owner` field (the session that executes and drives
 * the run — NOT the launcher; see the BRA-211 addendum) and stamps
 * the resolved session on the job record as `targetSession`, so the
 * scheduler (BRA-160) can route it. A run with no owner recorded
 * refuses an owner-targeted job loudly, and any other target value
 * is refused loudly too (a named agent is `targetName`, never a
 * `target` value). An absent target means untargeted: today's
 * behavior, unchanged.
 *
 * `targetName` names a registered agent (BRA-50, Design 1): at
 * dispatch the host resolves it through the worker registry to
 * the session that currently holds the agent and stamps that
 * session on the job record as `targetSession`, so the scheduler
 * can route it. An unknown name — or a closed name — is refused
 * loudly at dispatch and enqueues nothing. After resolution the
 * job is an ordinary owner-tagged job: every downstream rule
 * applies unchanged. A dark name still resolves to its last-seen
 * session (the job waits tagged to it, not silently re-routed);
 * the name report (GET /names/:name) is where the silence is
 * named. `target` and `targetName` together are refused — one
 * dispatch target per job.
 *
 * The arg is checked by toJsonValue() before trap() is called: a dirty
 * arg (undefined, function, Map, class instance, circular, ...) throws
 * synchronously here with a precise path, and the trap never dispatches.
 * A Date anywhere in the input crosses as its ISO string.
 */
export interface JobSpec<Input> {
  spec: string;
  input: Input;
  /** Declared expected tokens for this job (run-level cost
   * budget): the host charges it against the run's --max-tokens
   * cap before dispatch (a dispatch that would cross the cap is
   * refused named and the run parks held), and counts it in the
   * run's usage when the answer reports no actual tokens. Must
   * be a finite number >= 0 — anything else fails loudly at
   * dispatch. Absent = unknown token cost. */
  tokensEst?: number;
  /** Dispatch target (BRA-211): `"owner"` resolves at dispatch to
   * the run's `owner` field. Any other value is refused loudly by
   * the host (a named agent is `targetName`, never a `target`
   * value). Absent = untargeted. */
  target?: string;
  /** Named agent (BRA-50, Design 1): the registry name the host
   * resolves at dispatch to the session that currently holds the
   * agent, stamped on the job record as `targetSession`. Unknown
   * or closed names are refused loudly at dispatch. Never
   * together with `target` — one dispatch target per job. Absent
   * = untargeted. */
  targetName?: string;
  /** Streaming trap output (slice 15): with `stream: true` the
   * job's progress is journaled live as `trap-progress` events
   * while it runs — a direct-adapter worker streams by writing
   * `agentts-progress: <text-or-JSON>` lines (or any stderr
   * lines) to stderr; a pool job's mid-flight transitions are
   * already journaled. `agentts subscribe <runId>` tails /
   * replays / resumes (`--after <seq>`) the stream. The
   * terminal result is unchanged. Absent/false = today's
   * batch behavior, nothing streamed. */
  stream?: boolean;
  /** Per-trap timeouts (see TrapTimeouts): schedule-to-start /
   * start-to-close settle as a catchable TrapTimeout throw
   * naming the kind; a heartbeat miss (no progress signal
   * inside heartbeatMs — pair with stream: true so the worker
   * can signal) parks the run held named for an inbox resume
   * instead of failing it. Absent = no bounds. */
  timeouts?: TrapTimeouts;
}

export function job<Input, Output>(spec: JobSpec<Input>): Output {
  checkTrapTimeouts("job", spec.timeouts);
  if (spec.stream !== undefined && typeof spec.stream !== "boolean") {
    throw new Error(
      `job stream must be a boolean when present, got ${JSON.stringify(spec.stream) ?? String(spec.stream)} — streaming is opt-in with stream: true, never coerced`,
    );
  }
  return trapAndRefreshBoundLocals("job", withTrapSite(toJsonValue(spec, "job arg"), captureTrapSite())) as Output;
}

// -------------------------------------------------------------------- exec
/**
 * Run a shell command. The result type is fixed by the trap type.
 *
 * `cache: true` (cross-run trap result cache, exec-dedup first)
 * opts this exec into the host's persistent result cache
 * (<stateDir>/trap-cache/): a later run — including a later CLI
 * process over the same state dir — whose exec trap has the same
 * adapter, cmd, args, and cwd is answered from the cache without
 * re-executing, and the journal names the hit (`cacheHit: true` +
 * `cacheKey` on trap-dispatched/trap-result). Opt-in, default off:
 * setting it is the author's assertion that cmd+args+cwd fully
 * determine the result. The environment and the adapter's default
 * cwd (when `cwd` is absent) are NOT part of the key — a command
 * whose output depends on either must not set `cache`. Only a
 * validated exitCode-0 result is stored; a canned (mock-simulated)
 * answer never is.
 */
export interface ExecSpec {
  cmd: string;
  args?: string[];
  cwd?: string;
  cache?: boolean;
  /** Streaming trap output (slice 15): with `stream: true` the
   * command's stdout/stderr lines are journaled live as
   * `trap-progress` events while it runs (capped per trap,
   * over-cap lines counted in a `trap-progress-dropped`
   * event); `agentts subscribe <runId>` tails / replays /
   * resumes (`--after <seq>`) the stream. The terminal
   * ExecResult is byte-identical to the non-streaming path.
   * Absent/false = today's batch behavior. With `cache: true`
   * a cache hit emits no progress (nothing ran; the hit is
   * named on the journal as before). */
  stream?: boolean;
  /** Per-trap timeouts (see TrapTimeouts): schedule-to-start /
   * start-to-close settle as a catchable TrapTimeout throw
   * naming the kind (a start-to-close kill stops the command);
   * a heartbeat miss (no progress signal inside heartbeatMs —
   * pair with stream: true so output lines signal) parks the
   * run held named for an inbox resume instead of failing it.
   * Absent = no bounds. */
  timeouts?: TrapTimeouts;
  /** Secrets + environments (slice 18): name a target defined
   * with `agentts env add <name> [--protected] [--secret
   * INJECTED=HOST_VAR ...]`. A protected environment is a
   * host-enforced gate: the first exec naming it in a run
   * holds (no adapter auto-answers, `--gates auto` included)
   * until deliver-gate / inbox resume answers yes/no; the
   * approval is journaled and covers the run, a denial
   * refuses that exec named. Absent = no target. */
  environment?: string;
  /** Secret env names to inject from `environment` into the
   * exec child's process environment ONLY. The store holds
   * references (injected name -> host env var name), never
   * values; the host reads each value from its own env at
   * dispatch (after gate approval, for protected targets)
   * and it never crosses into the workflow, journal, queue,
   * snapshot, or cache — occurrences in stdout/stderr are
   * masked to "***" before recording/resume. Requires
   * `environment`; refused with `cache: true` or
   * `stream: true`, and on every non-exec trap. Declared
   * host variables are stripped from every other child env,
   * so a plain exec cannot read what the gate protects. */
  secrets?: string[];
}

export interface ExecResult {
  stdout: string;
  exitCode: number;
  stderr?: string;
}

export function exec(spec: ExecSpec): ExecResult {
  checkTrapTimeouts("exec", spec.timeouts);
  if (spec.stream !== undefined && typeof spec.stream !== "boolean") {
    throw new Error(
      `exec stream must be a boolean when present, got ${JSON.stringify(spec.stream) ?? String(spec.stream)} — streaming is opt-in with stream: true, never coerced`,
    );
  }
  if (spec.environment !== undefined && !/^[A-Za-z][A-Za-z0-9_-]*$/.test(spec.environment)) {
    throw new Error(
      `exec environment ${JSON.stringify(spec.environment)} is invalid — an environment name must match /^[A-Za-z][A-Za-z0-9_-]*$/ (e.g. "prod"); define it with: agentts env add <name>`,
    );
  }
  if (spec.secrets !== undefined) {
    if (!Array.isArray(spec.secrets) || spec.secrets.some((s) => typeof s !== "string" || !/^[A-Z_][A-Z0-9_]*$/.test(s))) {
      throw new Error(
        `exec secrets must be an array of env var names matching /^[A-Z_][A-Z0-9_]*$/, got ${JSON.stringify(spec.secrets)} — names only, never values`,
      );
    }
    if (spec.secrets.length && spec.environment === undefined) {
      throw new Error(
        `exec secrets [${spec.secrets.join(", ")}] need an environment — secrets are declared per target: agentts env add <name> --secret ${spec.secrets[0]}=<HOST_VAR>, then exec({ environment: "<name>", secrets: [...] })`,
      );
    }
  }
  return trapAndRefreshBoundLocals("exec", withTrapSite(toJsonValue(spec, "exec arg"), captureTrapSite())) as ExecResult;
}

// -------------------------------------------------------------------- gate
/**
 * Wait for a human answer. The result type is fixed by the trap type.
 *
 * A gate is a human checkpoint — but it only holds when the run is
 * driven by an adapter that holds gates. The direct and muse
 * adapters ALWAYS hold: the run suspends until a human delivers an
 * answer (CLI `deliver-gate` / this chat). The mock adapter — the
 * default outside the production state dir — auto-answers "yes"
 * unless the run is submitted AND driven with `--gates hold`
 * (BRA-119: `--gates` defaults to `auto`, and `run` and `queue run`
 * build separate Hosts, so the flag must be passed to BOTH). An
 * auto-answer is loud: the drive logs `GATE AUTO-ANSWERED` naming
 * the run and the trap, and the journal's `trap-dispatched` and
 * `trap-result` events carry `auto: true`. A workflow whose gate
 * is a real human checkpoint must be run with `--gates hold` on
 * both commands — otherwise the gate never holds and the run sails
 * through on "yes" with no human input.
 *
 * Named signal gate (signals + queries slice, Dec 22, 2026): with
 * `signal: "<name>"` the gate is an agent-addressable checkpoint.
 * It ALWAYS holds — no adapter auto-answers it, `--gates auto`
 * included — until an external agent delivers that exact name via
 * `agentts signal <runId> <name> '{"answer":"..."}'` (Host.signalRun).
 * The host validates the delivery before queueing anything: the
 * name must match the pending signal (a wrong name is refused,
 * named), the payload must be exactly `{answer: <non-empty string>}`,
 * and when `options` is set the answer must be one of them. A plain
 * `deliver-gate` cannot answer a named signal gate — that would
 * bypass the name check. `agentts query <runId> [name]`
 * (Host.queryRun) reads the suspended run's state mid-flight,
 * including the pending signal's name/question/options. Signal
 * names match /^[A-Za-z][A-Za-z0-9_-]*$/; anything else throws
 * here, synchronously, before the trap dispatches.
 */
export interface GateSpec {
  question: string;
  options?: string[];
  /** Named signal (see above): always holds until `agentts signal`
   * delivers this exact name with a validated answer. Absent =
   * an ordinary (unnamed) gate. */
  signal?: string;
}

export interface GateResult {
  answer: string;
}

export function gate(spec: GateSpec): GateResult {
  if (spec.signal !== undefined && !/^[A-Za-z][A-Za-z0-9_-]*$/.test(spec.signal)) {
    throw new Error(
      `gate signal name ${JSON.stringify(spec.signal)} is invalid — a signal name must match /^[A-Za-z][A-Za-z0-9_-]*$/ (e.g. "approve", "budget-ok")`,
    );
  }
  return trapAndRefreshBoundLocals("gate", withTrapSite(toJsonValue(spec, "gate arg"), captureTrapSite())) as GateResult;
}

// ------------------------------------------------------------------- sleep
/** Wait a duration from now. The result type is fixed by the trap type. */
export interface SleepSpec {
  ms: number;
}

export interface SleepResult {
  sleptMs: number;
}

export function sleep(spec: SleepSpec): SleepResult {
  return trapAndRefreshBoundLocals("sleep", withTrapSite(toJsonValue(spec, "sleep arg"), captureTrapSite())) as SleepResult;
}

// -------------------------------------------------------------------- cron
/**
 * Wait until a single datetime (one-shot — the name does NOT imply
 * recurrence). The result type is fixed by the trap type.
 */
export interface CronSpec {
  at: string; // one-shot datetime (ISO 8601)
}

export interface CronResult {
  scheduled: string;
}

export function cron(spec: CronSpec): CronResult {
  return trapAndRefreshBoundLocals("cron", withTrapSite(toJsonValue(spec, "cron arg"), captureTrapSite())) as CronResult;
}

// ------------------------------------------------------------------ decide
/**
 * A decision model instead of a full agent.
 *
 * The result type is generic: not every decide call is a cascade
 * tier — call sites supply a concrete, named type, e.g.
 * `decide<DecideResult>({ question: "pick one", options: ["a", "b"] })`.
 * There is deliberately no default result type here. The cascade's
 * decide tier uses DecideTierResult (the canonical Decision shape,
 * BRA-47, below); other decide calls name their own result type.
 */
export interface DecideSpec {
  question: string;
  options?: string[];
  /** Declared expected tokens (see JobSpec.tokensEst). */
  tokensEst?: number;
  /** Per-trap timeouts (see TrapTimeouts). A decide attempt
   * emits no progress signals, so heartbeatMs bounds its
   * whole runtime (settle is the only signal). Absent = no
   * bounds. */
  timeouts?: TrapTimeouts;
}

export function decide<Output>(spec: DecideSpec): Output {
  checkTrapTimeouts("decide", spec.timeouts);
  return trapAndRefreshBoundLocals("decide", withTrapSite(toJsonValue(spec, "decide arg"), captureTrapSite())) as Output;
}

// --------------------------------------------------------------------- run
/**
 * Run a sub-workflow as a child run (BRA-105, BRA-52 Q2 form B).
 *
 * `workflow` is the sub-workflow's file path; `input` is its entry
 * input, typed as `Input`. The sub-workflow's result IS the trap
 * result, typed as `Output` — the parent does not know the child's
 * code, only its path and its entry contract.
 *
 * Supply BOTH type arguments explicitly, as concrete, named types:
 * `run<ChildInput, ChildOutput>({ workflow: "./child.ts", input: {...} })`.
 * The output type cannot be inferred from the call — there is no
 * inference site for it — so omitting it leaves `Output = unknown`
 * and the host has no output contract to extract. Extra per-call
 * parameters belong inside `input`, not as extra fields here: the
 * spec shape is exactly `{ workflow, input }`, which is also
 * exactly the trap arg.
 *
 * The workflow path MUST be a string literal, like job's spec
 * literal: the host maps the trap to its contract by the key
 * `run:<workflow>` (see siteKeyFor), and the literal is what lets
 * the freeze pin the child file with the parent's closure at submit
 * (BRA-71). Relative paths resolve against the parent workflow's
 * directory; absolute paths are accepted as-is. A non-literal path
 * fails loudly at first run; a literal naming a missing file fails
 * loudly at first run too.
 *
 * Or call a PUBLISHED workflow by pinned ref (next-slices
 * 2026-12-23 slice 7): `workflow: "ref:judge@1.2.0"` resolves
 * the immutable name@version from the workflow registry
 * (the registry the parent run was submitted with, else the
 * state dir's own) — across repos, with the published source
 * snapshot verified before the child starts and the declared
 * input/output schemas checked at call/settle. A bare name
 * or @latest is unpinned and refused named (here, before
 * dispatch, and again at extraction); an unknown ref throws
 * catchably at the call site, like a child failure.
 *
 * Durability (the full story is in the host's resolveRunTrap, and
 * in workflows/README.md §3 — this is the contract the host keeps):
 * the child runs as a child run with its own runId
 * (`<trapId>/child`), own journal, own frozen closure, and own
 * checkpoint chain — it does NOT share the parent's journal or
 * extend the parent's snapshot chain. The parent suspends on the
 * run trap while the child runs; the child's result is delivered
 * as the trap result. A child failure throws at the call site with
 * the child's error name and message preserved (catchable by the
 * parent, BRA-40); a child cancelled with the parent throws
 * CancellationError. A child held at a gate holds the parent at
 * the run trap until the gate is answered. Nested run() calls work:
 * a child may itself call run().
 *
 * The arg is checked by toJsonValue() before trap() is called, as
 * for every wrapper. A Date anywhere in the input crosses as its
 * ISO string.
 *
 * Detached children + parent-close policy (backlog slice 13,
 * Temporal's ParentClosePolicy): pass `parentClosePolicy` and the
 * child starts as its OWN queued run instead of inline — the trap
 * returns a ChildHandle immediately (so write
 * `run<ChildInput, ChildHandle>({ workflow, input,
 * parentClosePolicy: "abandon" })`), the parent continues and may
 * close while the child is still live, and the policy says what
 * the host does to the child at parent close (done, failed, or
 * cancelled — however the parent ends):
 *   - "terminate": the child is cancelled hard at parent close —
 *     its queue entry flips to cancelled named, it never drives
 *     again, no cleanup code runs.
 *   - "request-cancel": cancellation is REQUESTED at parent close
 *     and delivered into the child at its next drive as a
 *     CancellationError at its suspended trap — catchable, so the
 *     child can clean up (more traps) and return done; uncaught,
 *     it ends cancelled. A child that never started is simply
 *     cancelled (nothing to clean up).
 *   - "abandon": the child is left alone — it drives to its own
 *     outcome independently of the parent, cross-shift.
 * The policy is required to detach on purpose: there is no silent
 * orphan default — the author names the lifecycle. A detached
 * child held at a gate does NOT hold the parent. The child runId
 * is the same deterministic `<trapId>/child`, so a parent
 * re-dispatch (crash/resume) reuses the one child run, never
 * starts a second. Provenance (parent, policy, and the action
 * taken at parent close) rides the child's queue entry and
 * `agentts query` on either run.
 */
export type ParentClosePolicy = "terminate" | "request-cancel" | "abandon";

/** What a detached run() returns: the child's identity + policy. */
export interface ChildHandle {
  childRunId: string;
  workflow: string;
  parentClosePolicy: ParentClosePolicy;
  /** The child's queue status when the handle was issued
   * ("queued" on first start; the live status on a re-dispatch
   * that found the child already started). */
  status: string;
}

export interface RunSpec<Input> {
  workflow: string;
  input: Input;
  /** Detach the child as its own queued run under this
   * parent-close policy (slice 13). Absent = synchronous child,
   * parent suspends until the child settles. */
  parentClosePolicy?: ParentClosePolicy;
}

export function run<Input, Output>(spec: RunSpec<Input>): Output {
  // Slice 7: an unpinned ref: literal refuses here, before
  // dispatch (extraction refuses it at first run too; a
  // direct trap() bypass is caught host-side at resolve).
  const workflowLiteral = (spec as RunSpec<Input>)?.workflow;
  if (typeof workflowLiteral === "string" && workflowLiteral.startsWith("ref:")) {
    const ref = workflowLiteral.slice("ref:".length);
    if (!ref.includes("@") || ref.endsWith("@latest") || ref.endsWith("@")) {
      throw new Error(
        `run: workflow ref ${JSON.stringify(ref)} is unpinned — name the exact version (e.g. "ref:${ref.replace(/@.*$/, "")}@1.0.0"); a bare name or @latest never resolves to the newest published version — nothing started`,
      );
    }
  }
  const policy = (spec as RunSpec<Input>)?.parentClosePolicy;
  if (
    policy !== undefined &&
    policy !== "terminate" &&
    policy !== "request-cancel" &&
    policy !== "abandon"
  ) {
    throw new Error(
      `run: parentClosePolicy must be "terminate", "request-cancel", or "abandon" (got ${JSON.stringify(policy)}) — nothing started`,
    );
  }
  return trapAndRefreshBoundLocals("run", withTrapSite(toJsonValue(spec, "run arg"), captureTrapSite())) as Output;
}


// ---------------------------------------------------------------- artifact
/**
 * Typed outputs passed by name (backlog slice 16).
 *
 *   const ref = putArtifact<Report>({ name: "report", value: report });
 *   const report = getArtifact<Report>({ name: "report" });
 *
 * putArtifact publishes a typed value under a name in the
 * host's artifact store (<stateDir>/artifacts/); getArtifact
 * consumes it by that name — from a later run, another
 * process, after a restart — instead of threading the value
 * through run inputs or hand-managed files. The host
 * validates the value against the producer's extracted type
 * at put and against the consumer's extracted type at get:
 * a value that does not satisfy the consumer's type throws
 * ArtifactTypeMismatch at the get call site (catchable),
 * naming the producer type, the consumer type, and the
 * schema issues — a typed pass, never an unvalidated blob.
 *
 * Every put appends a version (monotonic per name, content
 * hash chained to the previous version); putArtifact returns
 * the ArtifactRef { name, version, hash, ... }. getArtifact
 * reads the latest version by default; { version: N } pins
 * one (a pruned/absent version refuses named, never silently
 * serves the latest). A missing artifact throws
 * ArtifactRefusal named — get never returns a silent null.
 * Names match /^[A-Za-z][A-Za-z0-9_-]*([./][A-Za-z0-9][A-Za-z0-9_-]*)*$/
 * (e.g. "report", "judge/verdict") and MUST be string
 * literals: the name is the contract identity the host keys
 * extraction on (artifact-put:<name> / artifact-get:<name>),
 * like a job's spec. Supply the type argument explicitly, as
 * a concrete named type, on both sides.
 */
export interface ArtifactPutSpec<T> {
  name: string;
  value: T;
}

export interface ArtifactGetSpec {
  name: string;
  /** Pin a version; absent = latest. */
  version?: number;
}

/** What putArtifact returns: the stored version's identity. */
export interface ArtifactRef {
  name: string;
  version: number;
  hash: string;
  typeName: string | null;
  producerRunId: string | null;
  putAt: string;
}

const ARTIFACT_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*([./][A-Za-z0-9][A-Za-z0-9_-]*)*$/;

function checkArtifactName(name: unknown, verb: string): void {
  if (typeof name !== "string" || name.length > 128 || !ARTIFACT_NAME_RE.test(name)) {
    throw new Error(
      `${verb} name ${JSON.stringify(name) ?? String(name)} is invalid — an artifact name must match ${ARTIFACT_NAME_RE} and be at most 128 chars (e.g. "report", "judge/verdict") — nothing dispatched`,
    );
  }
}

export function putArtifact<T>(spec: ArtifactPutSpec<T>): ArtifactRef {
  checkArtifactName(spec?.name, "putArtifact");
  return trapAndRefreshBoundLocals(
    "artifact",
    withTrapSite(
      toJsonValue({ op: "put", name: spec.name, value: spec.value }, "putArtifact arg"),
      captureTrapSite(),
    ),
  ) as ArtifactRef;
}

export function getArtifact<T>(spec: ArtifactGetSpec): T {
  checkArtifactName(spec?.name, "getArtifact");
  if (spec.version !== undefined && (!Number.isInteger(spec.version) || spec.version < 1)) {
    throw new Error(
      `getArtifact version must be an integer >= 1, got ${JSON.stringify(spec.version) ?? String(spec.version)} — nothing dispatched`,
    );
  }
  return trapAndRefreshBoundLocals(
    "artifact",
    withTrapSite(
      toJsonValue(
        { op: "get", name: spec.name, ...(spec.version !== undefined ? { version: spec.version } : {}) },
        "getArtifact arg",
      ),
      captureTrapSite(),
    ),
  ) as T;
}

// ---------------------------------------------------------------- saga
/**
 * Saga compensation hooks — agent rollback on failure
 * (backlog slice 17).
 *
 *   const total = saga("checkout", (s) => {
 *     const hold = s.step({
 *       name: "reserve",
 *       do: () => exec({ cmd: "reserve", args: [id] }),
 *       compensate: () => exec({ cmd: "release", args: [id] }),
 *     });
 *     s.onCompensate("notify", () => exec({ cmd: "notify-undo", args: [] }));
 *     const charge = s.step({ name: "charge", do: ..., compensate: ... });
 *     return charge.stdout;
 *   });
 *
 * Steps run in order; each step's compensation hook is
 * registered when the step SUCCEEDS (or before it runs with
 * compensateOnFailure: true, for a step whose partial
 * effects must be undone even when it throws — that hook
 * receives undefined and must be idempotent). onCompensate
 * registers a bare rollback hook at any point. If anything
 * inside the saga body throws — a step, a trap, a
 * CancellationError delivered at a suspended trap — every
 * registered compensation runs in REVERSE registration
 * order, then the original error rethrows unchanged. A
 * compensation that itself throws never stops the rest:
 * all compensations are attempted, and the saga then
 * throws SagaError naming the original failure and every
 * compensation failure (never masking either). On success
 * no compensation runs and the body's value returns.
 *
 * Durability is the trap journal's: step and compensation
 * bodies are ordinary workflow code whose traps journal
 * like any other, so a driver killed mid-saga or
 * mid-compensation replays completed step/compensation
 * traps on restart (not re-executed) and resumes the
 * rollback where it stopped — reverse compensation
 * survives a restart, it does not restart from the top.
 * Compensation hooks must still be idempotent: a trap
 * re-dispatched after a crash between its effect and its
 * journal record is at-least-once, as exec/job already are.
 *
 * Every transition also fires a host-owned marker trap
 * (begin / step / hook / compensate / compensated /
 * compensation-failed / done / failed): the host journals
 * saga-* events and `agentts query` lists them, so the
 * rollback is provenance in the run record, not a side
 * channel — and it works on every adapter, mock included.
 * A saga(...) call synthesizes the marker site at
 * extraction (see extract.ts), like decisionCascade.
 * Names (saga and step/hook) match
 * /^[A-Za-z][A-Za-z0-9_-]*$/, at most 128 chars; step/hook
 * names are unique within one saga; at most 64
 * compensations per saga. A malformed registration refuses
 * named SagaRefusal BEFORE the step runs — a rollback that
 * cannot be named cannot be audited, so it never starts.
 */
export type SagaMarkerOp =
  | "begin"
  | "step"
  | "hook"
  | "compensate"
  | "compensated"
  | "compensation-failed"
  | "done"
  | "failed";

/** The host-owned saga marker trap's arg (see saga()). */
export interface SagaMarkerSpec {
  op: SagaMarkerOp;
  saga: string;
  step?: string;
  detail?: string;
}

/** What the host returns for a saga marker trap. */
export interface SagaMarkerResult {
  ok: boolean;
  op: SagaMarkerOp;
  saga: string;
  step?: string;
}

/** One compensation that threw during rollback. */
export interface SagaCompensationFailure {
  name: string;
  errorName: string;
  errorMessage: string;
}

/**
 * Thrown when rollback itself had failures: the original
 * error (name + message) and every compensation failure
 * are carried, so neither failure masks the other. When
 * every compensation succeeds the ORIGINAL error rethrows
 * unchanged instead — SagaError means the rollback is
 * incomplete and needs a human/agent to finish it.
 */
export class SagaError extends Error {
  readonly saga: string;
  readonly originalName: string;
  readonly originalMessage: string;
  readonly failures: SagaCompensationFailure[];
  constructor(
    sagaName: string,
    original: unknown,
    failures: SagaCompensationFailure[],
  ) {
    const o = sagaErrorRecord(original);
    super(
      `saga "${sagaName}" failed (${o.name}: ${o.message}) and ${failures.length} compensation(s) also failed: ` +
        failures.map((f) => `${f.name} (${f.errorName}: ${f.errorMessage})`).join("; ") +
        ` — rollback is incomplete; the named compensations still need to run`,
    );
    this.name = "SagaError";
    this.saga = sagaName;
    this.originalName = o.name;
    this.originalMessage = o.message;
    this.failures = failures;
  }
}

export interface SagaStepSpec<T> {
  name: string;
  do: () => T;
  /** Undo this step; receives the step's result. Registered
   * only after `do` succeeds (see compensateOnFailure). */
  compensate?: (result: T) => void;
  compensateOnFailure?: false;
}

export interface SagaStepSpecOnFailure<T> {
  name: string;
  do: () => T;
  /** Undo this step even if `do` throws; receives the
   * result, or undefined when `do` failed. Must be
   * idempotent — the step may have partially applied. */
  compensate: (result: T | undefined) => void;
  compensateOnFailure: true;
}

/** The registration surface handed to a saga body. */
export interface SagaContext {
  readonly name: string;
  step<T>(spec: SagaStepSpec<T>): T;
  step<T>(spec: SagaStepSpecOnFailure<T>): T;
  /** Register a bare rollback hook (no step): runs in
   * reverse registration order with the step compensations
   * if the saga body later throws. */
  onCompensate(name: string, compensate: () => void): void;
}

const SAGA_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const MAX_SAGA_COMPENSATIONS = 64;

function sagaErrorRecord(e: unknown): { name: string; message: string } {
  if (e !== null && typeof e === "object") {
    const rec = e as { name?: unknown; message?: unknown };
    return {
      name: typeof rec.name === "string" && rec.name ? rec.name : "Error",
      message: typeof rec.message === "string" ? rec.message : String(e),
    };
  }
  return { name: "Error", message: String(e) };
}

function checkSagaName(name: unknown, what: string): string {
  if (typeof name !== "string" || name.length > 128 || !SAGA_NAME_RE.test(name)) {
    const err = new Error(
      `${what} name ${JSON.stringify(name) ?? String(name)} is invalid — a saga/step name must match ${SAGA_NAME_RE} and be at most 128 chars (e.g. "checkout", "reserve-stock") — nothing dispatched`,
    );
    err.name = "SagaRefusal";
    throw err;
  }
  return name;
}

function sagaRefusal(message: string): Error {
  const err = new Error(message);
  err.name = "SagaRefusal";
  return err;
}

function sagaMarker(spec: SagaMarkerSpec): void {
  trap(
    "saga",
    withTrapSite(toJsonValue(spec, "saga marker arg"), captureTrapSite()),
  );
}

export function saga<T>(name: string, body: (s: SagaContext) => T): T {
  const sagaName = checkSagaName(name, "saga");
  if (typeof body !== "function") {
    throw sagaRefusal(
      `saga "${sagaName}" body must be a function (got ${body === null ? "null" : typeof body}) — nothing dispatched`,
    );
  }
  const compensations: { name: string; run: () => void }[] = [];
  const registered = new Set<string>();
  let closed = false;

  const register = (stepName: string, run: () => void): void => {
    if (closed) {
      throw sagaRefusal(
        `saga "${sagaName}" is already closed — compensation "${stepName}" registered too late (register inside the saga body, before it returns or throws); nothing registered`,
      );
    }
    if (registered.has(stepName)) {
      throw sagaRefusal(
        `saga "${sagaName}" already has a step/hook named "${stepName}" — step names are unique within a saga so the rollback record is unambiguous; nothing registered, the step did not run`,
      );
    }
    if (compensations.length >= MAX_SAGA_COMPENSATIONS) {
      throw sagaRefusal(
        `saga "${sagaName}" already has ${MAX_SAGA_COMPENSATIONS} compensations (the cap) — "${stepName}" refused; split the saga; nothing registered, the step did not run`,
      );
    }
    registered.add(stepName);
    compensations.push({ name: stepName, run });
  };

  const ctx: SagaContext = {
    name: sagaName,
    step<T>(spec: SagaStepSpec<T> | SagaStepSpecOnFailure<T>): T {
      const stepName = checkSagaName(spec?.name, `saga "${sagaName}" step`);
      if (typeof spec.do !== "function") {
        throw sagaRefusal(
          `saga "${sagaName}" step "${stepName}" do must be a function (got ${spec.do === null ? "null" : typeof spec.do}) — the step did not run`,
        );
      }
      if (spec.compensate !== undefined && typeof spec.compensate !== "function") {
        throw sagaRefusal(
          `saga "${sagaName}" step "${stepName}" compensate must be a function (got ${typeof spec.compensate}) — the step did not run`,
        );
      }
      if (
        spec.compensateOnFailure !== undefined &&
        spec.compensateOnFailure !== true &&
        spec.compensateOnFailure !== false
      ) {
        throw sagaRefusal(
          `saga "${sagaName}" step "${stepName}" compensateOnFailure must be a boolean (got ${JSON.stringify(spec.compensateOnFailure) ?? String(spec.compensateOnFailure)}) — never coerced; the step did not run`,
        );
      }
      if (spec.compensateOnFailure === true && !spec.compensate) {
        throw sagaRefusal(
          `saga "${sagaName}" step "${stepName}" sets compensateOnFailure without a compensate hook — there is nothing to run on failure; the step did not run`,
        );
      }
      // A duplicate/over-cap name refuses BEFORE the step
      // runs, even when the compensation would only register
      // after success: running a step whose rollback cannot
      // be registered is the failure this prevents.
      if (closed || registered.has(stepName) || compensations.length >= MAX_SAGA_COMPENSATIONS) {
        register(stepName, () => {}); // throws the named refusal
      }
      let result: T | undefined;
      if (spec.compensateOnFailure === true) {
        const compensate = spec.compensate;
        register(stepName, () => compensate(result));
      }
      result = spec.do();
      if (spec.compensateOnFailure !== true && spec.compensate) {
        const compensate = spec.compensate as (r: T) => void;
        const done = result;
        register(stepName, () => compensate(done));
      } else if (spec.compensateOnFailure !== true && !spec.compensate) {
        // No hook: still claim the name so a later duplicate
        // refuses and the step marker is unambiguous.
        registered.add(stepName);
      }
      sagaMarker({ op: "step", saga: sagaName, step: stepName });
      return result;
    },
    onCompensate(hookName: string, compensate: () => void): void {
      const checked = checkSagaName(hookName, `saga "${sagaName}" hook`);
      if (typeof compensate !== "function") {
        throw sagaRefusal(
          `saga "${sagaName}" hook "${checked}" compensate must be a function (got ${compensate === null ? "null" : typeof compensate}) — nothing registered`,
        );
      }
      register(checked, compensate);
      sagaMarker({ op: "hook", saga: sagaName, step: checked });
    },
  };

  sagaMarker({ op: "begin", saga: sagaName });
  let result: T;
  try {
    result = body(ctx);
    sagaMarker({ op: "done", saga: sagaName });
  } catch (original) {
    closed = true;
    const failures: SagaCompensationFailure[] = [];
    // Reverse registration order; every compensation is
    // attempted even when an earlier (later-registered) one
    // throws. Marker failures during rollback are recorded
    // but never stop the rollback itself.
    for (let i = compensations.length - 1; i >= 0; i--) {
      const comp = compensations[i];
      try {
        sagaMarker({ op: "compensate", saga: sagaName, step: comp.name });
      } catch (e) {
        const rec = sagaErrorRecord(e);
        failures.push({
          name: comp.name,
          errorName: rec.name,
          errorMessage: `compensate marker failed: ${rec.message}`,
        });
      }
      try {
        comp.run();
        try {
          sagaMarker({ op: "compensated", saga: sagaName, step: comp.name });
        } catch (e) {
          const rec = sagaErrorRecord(e);
          failures.push({
            name: comp.name,
            errorName: rec.name,
            errorMessage: `compensated marker failed: ${rec.message}`,
          });
        }
      } catch (e) {
        const rec = sagaErrorRecord(e);
        failures.push({ name: comp.name, errorName: rec.name, errorMessage: rec.message });
        try {
          sagaMarker({
            op: "compensation-failed",
            saga: sagaName,
            step: comp.name,
            detail: `${rec.name}: ${rec.message}`.slice(0, 500),
          });
        } catch {
          /* the failure is already recorded; a marker
             failure here must not stop the remaining rollback */
        }
      }
    }
    const o = sagaErrorRecord(original);
    try {
      sagaMarker({
        op: "failed",
        saga: sagaName,
        detail:
          `${o.name}: ${o.message}`.slice(0, 400) +
          (failures.length
            ? `; compensation failures: ${failures.map((f) => f.name).join(", ")}`
            : `; compensated ${compensations.length} step(s) in reverse order`),
      });
    } catch {
      /* preserve the original/SagaError below */
    }
    if (failures.length) throw new SagaError(sagaName, original, failures);
    throw original;
  }
  closed = true;
  return result;
}

// ------------------------------------------------------- run lifecycle
/**
 * Versioning patch + continue-as-new + search attributes
 * (backlog slice 19) + run state edited at the gate
 * (next-slices slice 5) — how a long agent run evolves,
 * stays queryable, and accepts a human correction while it
 * is suspended.
 *
 *   if (patched("v2-scoring")) { ...new branch... }
 *   else { ...old branch... }
 *
 *   const v = getVersion("scoring", DEFAULT_VERSION, 2);
 *
 *   upsertSearchAttributes({ team: "platform", attempt: 2 });
 *
 *   const locals = bindRunState({ plan: "draft", attempts: 1 });
 *   gate({ question: "ship this plan?", options: ["yes", "no"] });
 *   locals.plan; // already the edited value — no re-read
 *   const state = getRunState(); // same document, fresh copy
 *
 *   return continueAsNew<NextInput>({ input: nextState });
 *
 * Patch semantics in THIS engine: a submitted run executes
 * its frozen workflow copy, so editing the file never
 * changes an in-flight run — the old branch matters when a
 * run's LINEAGE replays under new code. The first
 * patched/getVersion decision in a run is recorded as a
 * journal version-marker and every later call (restart,
 * fork seed, replay) returns the recorded version. A fresh
 * run takes the new branch (maxSupported). A fork or replay
 * whose source history has no marker for the change id is
 * pre-patch history and takes the old branch
 * (DEFAULT_VERSION = -1; patched() is false) — replaying a
 * recorded run against patched code reproduces the recorded
 * trap sequence instead of silently switching branches.
 * A continue-as-new successor is a new run and takes the
 * new branch: CAN is the migration path off old code.
 * Once no pre-patch lineage remains, replace the branch
 * with deprecatePatch(changeId) and the new code
 * unconditionally; deprecating while a recorded old-branch
 * marker is in this run's history refuses named.
 * getVersion bounds are integers with
 * -1 <= minSupported <= maxSupported; a recorded version
 * outside the bounds (support dropped) refuses named
 * VersionRefusal — the branch is never guessed. Change ids
 * match /^[A-Za-z][A-Za-z0-9_-]*$/, at most 128 chars.
 *
 * Search attributes are typed key-values on the run
 * (string | finite number | boolean | string[]), set at
 * submit with --search-attr key=value / key:=<json>,
 * upserted here (null deletes a key), inherited by a
 * continue-as-new successor, and found with
 * `agentts search --attr team=platform`. At most 32 keys,
 * 8KiB serialized — an index, not a payload. A malformed
 * key/value refuses named SearchAttributeRefusal and
 * writes nothing.
 *
 * continueAsNew ends this run's history and starts a
 * successor run with fresh history: same workflow file
 * re-frozen as it stands NOW (code edits since submit are
 * picked up — that is the point), or `workflow` (a string
 * literal path, resolved against this workflow's
 * directory) for a successor workflow. The successor
 * inherits adapter, owner/launcher, priority, keep, cost
 * cap, concurrency group (without cancel-in-progress),
 * search attributes merged with spec.searchAttributes
 * (null deletes), and this run's state document: the
 * successor's first getRunState() observes the document
 * as it stands at the rollover (held-state edits included),
 * alongside its fresh input — state is carried, history is
 * not. spec.runState replaces the carried document
 * ({} starts the successor with empty state); a garbage
 * spec/runState refuses named, no successor started. The
 * carried document rides the successor's queue entry, so
 * it lands atomically with the enqueue (a crash around the
 * rollover reuses the one successor, state intact) and the
 * successor journal stays bounded — one fresh history, no
 * replayed predecessor events. The old run is closed
 * named: `agentts status` reports it continued-as-new and
 * points at the successor (not plain done), query names
 * the link both ways with the carried state keys, and the
 * timeline names the successor it continued as. Its runId
 * is deterministic
 * (<runId>-can-<generation>), so a crash/re-dispatch
 * reuses the one successor, never starts a second; it
 * drives in the same queue run's follow-up pass. Return
 * the result immediately: any later trap in this run
 * (saga markers excepted) refuses named
 * ContinueAsNewRefusal, because this run has already
 * continued. A successor input the entry contract refuses,
 * a missing workflow, or a lineage past 100 generations
 * refuses named ContinueAsNewRefusal with no successor
 * enqueued — catchable, so the run can finish another way.
 * Supply the input type argument explicitly, as a
 * concrete named type, like run<Input, Output>.
 *
 * Run state (next-slices slice 5) is the workflow's
 * published working document: setRunState({...}) replaces
 * it, getRunState() reads the current document ({} when
 * never set). While the run is HELD — suspended at a gate,
 * cost-parked, parked in the inbox — an agent or human can
 * edit it before resume:
 *
 *   agentts state <runId>                     # show it
 *   agentts state edit <runId> '{"plan":"revised","note":null}'
 *
 * A patch value sets the key, null deletes it. The edit is
 * validated (only held runs are editable — running, queued,
 * and terminal runs refuse named; a patch that changes
 * nothing refuses named), the diff is journaled
 * (`state-edited`, before/after per changed key), and the
 * resumed workflow observes the edited values two ways:
 * getRunState() re-reads the document, and BOUND SNAPSHOT
 * LOCALS are refreshed in place — bindRunState({...})
 * publishes the document (like setRunState) and returns a
 * locals object whose identity is stable for the run; after
 * every wrapper trap settles (gate/signal answer, cost-park
 * or heartbeat-park re-dispatch, sleep wake, job/exec/decide
 * settle, value or throw) the object is mirrored from the
 * journal document before workflow code reads it again, so
 * `locals.plan` after the gate IS the edited value with no
 * re-read. The binding is journaled (`state-set` with
 * boundLocals, `state-edited` likewise; `agentts state` /
 * query name it), and replay honors it: a replayed held edit
 * is applied before the held trap dispatches, so the
 * replay's bound locals refresh to the edited document too.
 * Precise residual: plain copies already read into local
 * variables (`let plan = state.plan`, destructured
 * primitives) are snapshot values — the snapshot format
 * carries no name-to-slot map, so no edit reaches those;
 * bind the object and read properties off it. Mutating a
 * bound object locally publishes nothing — the journal
 * document wins at the next refresh; publish with
 * setRunState()/bindRunState(). Nested values are replaced
 * wholesale on refresh (top-level identity only). State is
 * journal-derived (the last state-set/state-edited event),
 * so it survives restarts and driver kills. Caps: 64 keys,
 * 32KiB serialized, keys match /^[A-Za-z][A-Za-z0-9_-]*$/.
 * State is journaled in plaintext — never put a secret in
 * it; secret-named keys (apiToken, password, client_secret)
 * refuse named StateEditRefusal at every depth, on the set
 * and on the edit alike. A continue-as-new successor
 * inherits this document (see above) unless the spec's
 * runState replaces it.
 *
 * All helpers fire one host-owned "lifecycle" trap
 * (synthesized at extraction like saga), so every adapter,
 * mock included, decides/journals identically and
 * `agentts query` lists version markers, search
 * attributes, the run state, and the continue-as-new link.
 *
 * Cross-thread store (next-slices slice 6) rides the same
 * trap: storePut/storeGet/storeDelete/storeList/storeSearch
 * are queryable long-term memory across runs — a fact one
 * thread learns, a later run (another process, after a
 * restart) retrieves by key or finds by text/tag/prefix
 * search. Entries are namespace-scoped (another namespace's
 * key reads exactly like a missing key), latest put wins
 * with a monotonic revision and put provenance (run + when),
 * and the CLI mirrors the verbs (`agentts store
 * put|get|delete|list|search`). Not artifacts (typed,
 * versioned producer/consumer contracts) and not run state
 * (one run's document): untyped JSON memory, 64KiB per
 * value, plaintext — secret-named keys refuse named
 * StoreRefusal, as do bad keys/tags, oversize values, and a
 * corrupt store (fail closed, never silently reset).
 */

/** The pre-patch default version getVersion returns for
 * pre-patch lineage. */
export const DEFAULT_VERSION = -1;

/** One search attribute value. */
export type SearchAttributeValue = string | number | boolean | string[];

/** A run's search attributes, by key. */
export interface SearchAttributes {
  [key: string]: SearchAttributeValue;
}

/** An upsert: a value sets the key, null deletes it. */
export interface SearchAttributeUpsert {
  [key: string]: SearchAttributeValue | null;
}

export interface ContinueAsNewSpec<Input> {
  /** The successor run's entry input, typed as Input. */
  input: Input;
  /** Successor workflow path (string literal, resolved
   * against this workflow's directory). Absent = this
   * workflow, re-frozen as it stands now. */
  workflow?: string;
  /** Attribute overrides merged over the inherited
   * attributes (null deletes a key). */
  searchAttributes?: SearchAttributeUpsert;
  /** State document the successor starts with. Absent =
   * this run's current document, carried across the
   * rollover; {} = start empty. */
  runState?: RunState;
}

/** What continueAsNew returns: the successor's identity.
 * Return it immediately — this run has continued. */
export interface ContinueAsNewResult {
  continuedAsNew: true;
  successorRunId: string;
  /** Successor generation (1 for the first continuation). */
  generation: number;
  workflow: string;
}

/** One run-state value: any JSON value. */
export type RunStateValue =
  | string
  | number
  | boolean
  | null
  | RunStateValue[]
  | { [key: string]: RunStateValue };

/** A run's published state document, by key. */
export interface RunState {
  [key: string]: RunStateValue;
}

/** One cross-thread store entry (next-slices slice 6):
 * queryable long-term memory that outlives the run that put
 * it. See storePut below. */
export interface StoreEntry {
  key: string;
  value: JsonValue;
  tags: string[];
  namespace: string;
  /** Puts to this key so far (1-based, monotonic). */
  revision: number;
  hash: string;
  /** Run that last put it, or null for a CLI put. */
  putByRunId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StorePutSpec {
  key: string;
  value: JsonValue;
  tags?: string[];
}

export interface StoreSearchSpec {
  /** Free text: whitespace-separated terms, ALL must match
   * (case-insensitive substring over key, tags, value JSON). */
  query?: string;
  /** Exact tag match. */
  tag?: string;
  /** Key prefix match. */
  prefix?: string;
  /** Max entries returned (1..200, default 50); the result's
   * total counts every match. */
  limit?: number;
}

export interface StoreSearchResult {
  entries: StoreEntry[];
  total: number;
}

/** The host-owned lifecycle trap's arg (see above). */
export interface LifecycleSpec {
  op:
    | "patched"
    | "getVersion"
    | "deprecatePatch"
    | "continueAsNew"
    | "upsertSearchAttributes"
    | "getRunState"
    | "setRunState"
    | "bindRunState"
    | "storePut"
    | "storeGet"
    | "storeDelete"
    | "storeList"
    | "storeSearch";
  changeId?: string;
  minSupported?: number;
  maxSupported?: number;
  input?: JsonValue;
  workflow?: string;
  searchAttributes?: SearchAttributeUpsert;
  runState?: RunState;
  state?: RunState;
  key?: string;
  value?: JsonValue;
  tags?: string[];
  query?: string;
  tag?: string;
  prefix?: string;
  limit?: number;
}

/** What the host returns for a lifecycle trap. */
export interface LifecycleResult {
  op: string;
  changeId?: string;
  version?: number;
  patched?: boolean;
  deprecated?: boolean;
  successorRunId?: string;
  generation?: number;
  workflow?: string;
  searchAttributes?: SearchAttributes;
  state?: RunState;
  entry?: StoreEntry | null;
  entries?: StoreEntry[];
  total?: number;
}

const CHANGE_ID_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const SEARCH_ATTRIBUTE_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;

function lifecycleRefusal(name: string, message: string): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

function checkChangeId(changeId: unknown, verb: string): string {
  if (typeof changeId !== "string" || changeId.length > 128 || !CHANGE_ID_RE.test(changeId)) {
    throw lifecycleRefusal(
      "VersionRefusal",
      `${verb} change id ${JSON.stringify(changeId) ?? String(changeId)} is invalid — a change id must match ${CHANGE_ID_RE} and be at most 128 chars (e.g. "v2-scoring"); no branch taken`,
    );
  }
  return changeId;
}

function checkSearchAttributeUpsert(
  upsert: unknown,
  verb: string,
): SearchAttributeUpsert {
  if (upsert === null || typeof upsert !== "object" || Array.isArray(upsert)) {
    throw lifecycleRefusal(
      "SearchAttributeRefusal",
      `${verb} needs an object mapping key to value (null deletes), got ${JSON.stringify(upsert) ?? String(upsert)}; nothing written`,
    );
  }
  const entries = Object.entries(upsert as Record<string, unknown>);
  if (!entries.length) {
    throw lifecycleRefusal(
      "SearchAttributeRefusal",
      `${verb}({}) names no key — set or delete at least one attribute; nothing written`,
    );
  }
  for (const [key, value] of entries) {
    if (key.length > 64 || !SEARCH_ATTRIBUTE_KEY_RE.test(key)) {
      throw lifecycleRefusal(
        "SearchAttributeRefusal",
        `${verb} key ${JSON.stringify(key)} is invalid — a search attribute key must match ${SEARCH_ATTRIBUTE_KEY_RE} and be at most 64 chars; nothing written`,
      );
    }
    const ok =
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value)) ||
      (Array.isArray(value) && value.every((v) => typeof v === "string"));
    if (!ok) {
      throw lifecycleRefusal(
        "SearchAttributeRefusal",
        `${verb} attribute "${key}" value ${JSON.stringify(value) ?? String(value)} is not a string, finite number, boolean, string list, or null (delete); nothing written`,
      );
    }
  }
  return upsert as SearchAttributeUpsert;
}

function lifecycleTrap(spec: LifecycleSpec): LifecycleResult {
  return trap(
    "lifecycle",
    withTrapSite(toJsonValue(spec, "lifecycle arg"), captureTrapSite()),
  ) as LifecycleResult;
}

/** True when this run takes the new branch for `changeId`
 * (see the section header for old vs new lineage). */
export function patched(changeId: string): boolean {
  const id = checkChangeId(changeId, "patched");
  return lifecycleTrap({ op: "patched", changeId: id }).patched === true;
}

/** The recorded version for `changeId`: maxSupported for a
 * fresh run, DEFAULT_VERSION (-1) for pre-patch lineage,
 * the marker's version thereafter. */
export function getVersion(
  changeId: string,
  minSupported: number,
  maxSupported: number,
): number {
  const id = checkChangeId(changeId, "getVersion");
  if (
    !Number.isInteger(minSupported) ||
    !Number.isInteger(maxSupported) ||
    minSupported < -1 ||
    maxSupported < 0 ||
    minSupported > maxSupported
  ) {
    throw lifecycleRefusal(
      "VersionRefusal",
      `getVersion("${id}", ${JSON.stringify(minSupported)}, ${JSON.stringify(maxSupported)}) bounds are invalid — need integers with -1 <= minSupported <= maxSupported and maxSupported >= 0; no branch taken`,
    );
  }
  const result = lifecycleTrap({
    op: "getVersion",
    changeId: id,
    minSupported,
    maxSupported,
  });
  return result.version ?? DEFAULT_VERSION;
}

/** Mark `changeId` deprecated: the new code is now
 * unconditional. Refuses named while this run's history
 * carries a recorded old-branch marker. */
export function deprecatePatch(changeId: string): void {
  const id = checkChangeId(changeId, "deprecatePatch");
  lifecycleTrap({ op: "deprecatePatch", changeId: id });
}

/** Set/delete this run's search attributes; returns the
 * full attribute map after the upsert. */
export function upsertSearchAttributes(
  upsert: SearchAttributeUpsert,
): SearchAttributes {
  const checked = checkSearchAttributeUpsert(upsert, "upsertSearchAttributes");
  return (
    lifecycleTrap({ op: "upsertSearchAttributes", searchAttributes: checked })
      .searchAttributes ?? {}
  );
}

const RUN_STATE_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
/** Mirror of the host's secret-key guard (run-state.ts): the
 * last key segment names a credential. The host re-checks at
 * dispatch — this copy only fails faster, in-workflow. */
const SECRET_KEY_SEGMENTS = new Set([
  "secret", "secrets", "token", "tokens", "password", "passwd",
  "credential", "credentials", "auth", "apikey", "privatekey",
  "accesskey",
]);
function isSecretStateKey(key: string): boolean {
  const segments = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[-_\s]+/)
    .map((s) => s.toLowerCase())
    .filter(Boolean);
  if (!segments.length) return false;
  if (SECRET_KEY_SEGMENTS.has(segments[segments.length - 1])) return true;
  return (
    segments.length >= 2 &&
    SECRET_KEY_SEGMENTS.has(
      segments[segments.length - 2] + segments[segments.length - 1],
    )
  );
}

function checkRunState(state: unknown, verb: string): RunState {
  if (state === null || typeof state !== "object" || Array.isArray(state)) {
    throw lifecycleRefusal(
      "StateEditRefusal",
      `${verb} needs a state object mapping key to JSON value, got ${JSON.stringify(state) ?? String(state)}; nothing journaled`,
    );
  }
  for (const key of Object.keys(state as Record<string, unknown>)) {
    if (key.length > 64 || !RUN_STATE_KEY_RE.test(key)) {
      throw lifecycleRefusal(
        "StateEditRefusal",
        `${verb} key ${JSON.stringify(key)} is invalid — a state key must match ${RUN_STATE_KEY_RE} and be at most 64 chars; nothing journaled`,
      );
    }
    if (isSecretStateKey(key)) {
      throw lifecycleRefusal(
        "StateEditRefusal",
        `${verb} key ${JSON.stringify(key)} names a secret — run state is journaled in plaintext and is never a secret store; nothing journaled`,
      );
    }
  }
  return state as RunState;
}

/** Publish this run's working state (replaces the whole
 * document; {} clears it). While the run is held at a gate,
 * a human/agent may edit it with `agentts state edit` — the
 * diff is journaled and getRunState() after resume observes
 * the edit. Bound snapshot locals (bindRunState) mirror the
 * new document immediately. Returns the published document. */
export function setRunState(state: RunState): RunState {
  const checked = checkRunState(state, "setRunState");
  const published =
    lifecycleTrap({
      op: "setRunState",
      state: toJsonValue(checked, "setRunState state") as RunState,
    }).state ?? {};
  applyBoundLocals(published);
  return published;
}

/** Read this run's current state document — including any
 * edit made while the run was held. {} when never set.
 * Bound snapshot locals mirror the document read. */
export function getRunState(): RunState {
  const state = lifecycleTrap({ op: "getRunState" }).state ?? {};
  applyBoundLocals(state);
  return state;
}

/** A bound snapshot-locals object: the run-state document
 * mirrored in place into this object after every wrapper
 * trap settles (see the section header). Same shape as
 * RunState; identity, not shape, is the binding. */
export type BoundRunState = RunState;

/** Publish `initial` as this run's state document (exactly
 * like setRunState — replaces the whole document, same
 * validation, same secret-key refusal) and return BOUND
 * SNAPSHOT LOCALS: an object with stable identity for the
 * life of the run that every wrapper-trap resume refreshes
 * in place from the journal document. A held-state edit
 * (`agentts state edit`) therefore reaches locals the
 * workflow already holds:
 *
 *   const locals = bindRunState({ plan: "draft", attempts: 1 });
 *   gate({ question: "ship this plan?" });
 *   locals.plan; // the edited value, no getRunState() re-read
 *
 * Read properties off the bound object after a trap; plain
 * copies (`let plan = locals.plan` before the gate) are
 * snapshot values no edit reaches. Mutating the bound object
 * publishes nothing — the journal document wins at the next
 * refresh. Binding again publishes the new document and
 * returns another view; every bound view mirrors the one
 * document. The binding is journaled (`state-set` with
 * boundLocals) so `agentts state`/query and the state-edited
 * event name it. */
export function bindRunState(initial: RunState): BoundRunState {
  const checked = checkRunState(initial, "bindRunState");
  const published =
    lifecycleTrap({
      op: "bindRunState",
      state: toJsonValue(checked, "bindRunState state") as RunState,
    }).state ?? {};
  const locals: Record<string, unknown> = {};
  boundLocalsRegistry.push(locals);
  applyBoundLocals(published);
  return locals as BoundRunState;
}

// ------------------------------------------------- cross-thread store
const STORE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*([./][A-Za-z0-9][A-Za-z0-9_-]*)*$/;
const STORE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** Mirror of the host's store validation (memory-store.ts):
 * the host re-checks at dispatch — this copy only fails
 * faster, in-workflow, with the same named refusal. */
function checkStoreKey(key: unknown, verb: string): string {
  if (typeof key !== "string" || key.length > 256 || !STORE_KEY_RE.test(key)) {
    throw lifecycleRefusal(
      "StoreRefusal",
      `${verb} key ${JSON.stringify(key) ?? String(key)} is invalid — a key must match ${STORE_KEY_RE} and be at most 256 chars (e.g. "thread/42/summary"); nothing written or read`,
    );
  }
  const last = key.split(/[./]/).pop() ?? key;
  if (isSecretStateKey(last)) {
    throw lifecycleRefusal(
      "StoreRefusal",
      `${verb} key ${JSON.stringify(key)} names a secret — the store is plaintext long-term memory and is never a secret store; nothing written or read`,
    );
  }
  return key;
}

function checkStoreSearch(spec: StoreSearchSpec, verb: string): StoreSearchSpec {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw lifecycleRefusal(
      "StoreRefusal",
      `${verb} needs a spec object { query?, tag?, prefix?, limit? }, got ${JSON.stringify(spec) ?? String(spec)}; nothing read`,
    );
  }
  if (
    spec.query !== undefined &&
    (typeof spec.query !== "string" || !spec.query.trim() || spec.query.length > 256)
  ) {
    throw lifecycleRefusal(
      "StoreRefusal",
      `${verb} query must be non-empty text of at most 256 chars; nothing read`,
    );
  }
  if (
    spec.tag !== undefined &&
    (typeof spec.tag !== "string" || spec.tag.length > 64 || !STORE_TAG_RE.test(spec.tag))
  ) {
    throw lifecycleRefusal(
      "StoreRefusal",
      `${verb} tag ${JSON.stringify(spec.tag)} is invalid — a tag must match ${STORE_TAG_RE} and be at most 64 chars; nothing read`,
    );
  }
  if (
    spec.prefix !== undefined &&
    (typeof spec.prefix !== "string" ||
      !spec.prefix ||
      spec.prefix.length > 256 ||
      /[^A-Za-z0-9_./-]/.test(spec.prefix))
  ) {
    throw lifecycleRefusal(
      "StoreRefusal",
      `${verb} prefix ${JSON.stringify(spec.prefix)} is invalid — a key prefix of at most 256 chars from [A-Za-z0-9_./-]; nothing read`,
    );
  }
  if (
    spec.limit !== undefined &&
    (!Number.isInteger(spec.limit) || spec.limit < 1 || spec.limit > 200)
  ) {
    throw lifecycleRefusal(
      "StoreRefusal",
      `${verb} limit must be an integer in [1, 200], got ${JSON.stringify(spec.limit)}; nothing read`,
    );
  }
  return spec;
}

/** Deep secret/prototype key scan of a put value (mirror of
 * the host's check; runs before the JSON boundary so the
 * refusal is StoreRefusal named, not a boundary error). */
function checkStoreValueKeys(value: unknown, depth: number): void {
  if (value === null || typeof value !== "object" || depth > 16) return;
  if (Array.isArray(value)) {
    for (const item of value) checkStoreValueKeys(item, depth + 1);
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") {
      throw lifecycleRefusal(
        "StoreRefusal",
        `storePut value key ${JSON.stringify(k)} is a prototype key — never stored; nothing written`,
      );
    }
    if (isSecretStateKey(k)) {
      throw lifecycleRefusal(
        "StoreRefusal",
        `storePut value key ${JSON.stringify(k)} names a secret — the store is plaintext long-term memory and is never a secret store; nothing written`,
      );
    }
    checkStoreValueKeys(v, depth + 1);
  }
}

/** Put a memory entry under `key` (create or replace; latest
 * wins, revision counts puts). Tags make it findable by
 * storeSearch. Returns the stored entry with provenance.
 * A crash re-dispatch of the same put is idempotent. */
export function storePut(spec: StorePutSpec): StoreEntry {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw lifecycleRefusal(
      "StoreRefusal",
      `storePut needs a spec object { key, value, tags? }, got ${JSON.stringify(spec) ?? String(spec)}; nothing written`,
    );
  }
  const key = checkStoreKey(spec.key, "storePut");
  if (
    spec.tags !== undefined &&
    (!Array.isArray(spec.tags) ||
      spec.tags.length > 16 ||
      spec.tags.some(
        (t) => typeof t !== "string" || t.length > 64 || !STORE_TAG_RE.test(t),
      ))
  ) {
    throw lifecycleRefusal(
      "StoreRefusal",
      `storePut tags must be at most 16 tags matching ${STORE_TAG_RE} (<= 64 chars each); nothing written`,
    );
  }
  checkStoreValueKeys(spec.value, 1);
  const result = lifecycleTrap({
    op: "storePut",
    key,
    value: toJsonValue(spec.value, "storePut value") as JsonValue,
    ...(spec.tags !== undefined ? { tags: spec.tags } : {}),
  });
  return result.entry as StoreEntry;
}

/** Get the entry under `key`, or null when absent — a memory
 * miss (including another namespace's key, indistinguishable
 * by design) is ordinary, not an error. */
export function storeGet(key: string): StoreEntry | null {
  const checked = checkStoreKey(key, "storeGet");
  return lifecycleTrap({ op: "storeGet", key: checked }).entry ?? null;
}

/** Delete the entry under `key`; returns what was deleted.
 * A missing key refuses named StoreRefusal. */
export function storeDelete(key: string): StoreEntry {
  const checked = checkStoreKey(key, "storeDelete");
  return lifecycleTrap({ op: "storeDelete", key: checked }).entry as StoreEntry;
}

/** List this namespace's entries (optionally prefix/tag
 * filtered), key-sorted, capped at limit (default 50) with
 * the full match count in `total`. */
export function storeList(spec: StoreSearchSpec = {}): StoreSearchResult {
  const checked = checkStoreSearch(spec, "storeList");
  const result = lifecycleTrap({ op: "storeList", ...checked });
  return { entries: result.entries ?? [], total: result.total ?? 0 };
}

/** Search this namespace's memory: text terms (ALL must
 * match, case-insensitive, over key/tags/value), exact tag,
 * and/or key prefix — at least one filter required. */
export function storeSearch(spec: StoreSearchSpec): StoreSearchResult {
  const checked = checkStoreSearch(spec, "storeSearch");
  if (
    checked.query === undefined &&
    checked.tag === undefined &&
    checked.prefix === undefined
  ) {
    throw lifecycleRefusal(
      "StoreRefusal",
      `storeSearch needs a query, a tag, or a key prefix — use storeList() to see everything; nothing read`,
    );
  }
  const result = lifecycleTrap({ op: "storeSearch", ...checked });
  return { entries: result.entries ?? [], total: result.total ?? 0 };
}

/** End this run and start its successor with fresh history
 * (see the section header). Return the result immediately. */
export function continueAsNew<Input>(
  spec: ContinueAsNewSpec<Input>,
): ContinueAsNewResult {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw lifecycleRefusal(
      "ContinueAsNewRefusal",
      `continueAsNew needs a spec object { input, workflow?, searchAttributes?, runState? }, got ${JSON.stringify(spec) ?? String(spec)}; no successor started`,
    );
  }
  for (const key of Object.keys(spec)) {
    if (!["input", "workflow", "searchAttributes", "runState"].includes(key)) {
      throw lifecycleRefusal(
        "ContinueAsNewRefusal",
        `continueAsNew spec carries unknown field "${key}" — allowed fields are input, workflow, searchAttributes, runState; no successor started`,
      );
    }
  }
  let runState: RunState | undefined;
  if (spec.runState !== undefined) {
    try {
      runState = checkRunState(spec.runState, "continueAsNew runState");
    } catch (e) {
      const rec = e as { message?: string };
      throw lifecycleRefusal(
        "ContinueAsNewRefusal",
        `${rec.message ?? String(e)}; no successor started`,
      );
    }
  }
  if (
    spec.workflow !== undefined &&
    (typeof spec.workflow !== "string" || !spec.workflow)
  ) {
    throw lifecycleRefusal(
      "ContinueAsNewRefusal",
      `continueAsNew workflow must be a non-empty string literal path (got ${JSON.stringify(spec.workflow)}); no successor started`,
    );
  }
  const searchAttributes =
    spec.searchAttributes !== undefined
      ? checkSearchAttributeUpsert(spec.searchAttributes, "continueAsNew searchAttributes")
      : undefined;
  const result = lifecycleTrap({
    op: "continueAsNew",
    ...(spec.input !== undefined
      ? { input: toJsonValue(spec.input, "continueAsNew input") as JsonValue }
      : {}),
    ...(spec.workflow !== undefined ? { workflow: spec.workflow } : {}),
    ...(searchAttributes !== undefined ? { searchAttributes } : {}),
    ...(runState !== undefined
      ? { runState: toJsonValue(runState, "continueAsNew runState") as RunState }
      : {}),
  });
  return {
    continuedAsNew: true,
    successorRunId: result.successorRunId ?? "",
    generation: result.generation ?? 0,
    workflow: result.workflow ?? "",
  };
}

// ------------------------------------------------------- decision cascade (BRA-47)
/**
 * The canonical Decision shape + decisionCascade() (BRA-47).
 *
 * A Decision is the shared result shape for exec, decide, job, and
 * gate WHEN THEY ARE USED AS DECISIONS. Not all gates/jobs/execs
 * are decisions — the shape is a convention for decision-use, not a
 * constraint on the trap type. A gate used as a decision tier returns
 * confidence 1.0: a human answer is authoritative and terminal.
 *
 * decisionCascade(spec) runs one decision spec — question, options,
 * optional context, optional exec command — through the tiers cheap
 * to expensive (exec -> decide -> job -> gate), with the SAME inputs
 * at every tier, stopping at the first tier at or above its
 * threshold. It escalates on low confidence, abstention, or error,
 * and ultimately to a human. It is ordinary workflow-side code
 * built on the trap wrappers — NOT a core builtin or trap — so it
 * is testable with the mock plugin, and the plugin journals every
 * attempt, so the escalation path is visible audit evidence.
 *
 * Thresholds live in the spec, possibly per-tier
 * (spec.thresholds.exec/decide/job, falling back to spec.threshold).
 * Confidence is NOT comparable across tiers — a decision model's
 * 0.8 is calibrated, an agent's self-reported 0.8 is less so — so
 * there is NO default threshold anywhere in this module: a tier
 * with no threshold in the spec fails loudly (before any trap
 * fires) instead of silently inheriting a number nobody chose.
 * The gate needs no threshold: its confidence is 1.0, which meets
 * any threshold <= 1, so it always settles the cascade.
 *
 * Tier contracts (what each tier must return to count as a decision):
 *   - exec: the spec's exec command must print EXACTLY one JSON
 *     object on stdout: { choice, confidence }. Free text is not a
 *     decision — unparseable stdout is an ABSTENTION, not a choice.
 *     A non-zero exit is an ERROR. The choice must be one of
 *     spec.options and confidence a finite number in [0, 1];
 *     anything else is an abstention.
 *   - decide: the decide trap (the local model in decision-model.ts)
 *     returns { choice, confidence }; the same choice/confidence
 *     checks apply. The local model never abstains — a question with
 *     no parseable signal falls back to the first option at
 *     confidence 0.5, which the cascade treats as a below-threshold
 *     answer (it escalates by the threshold, not by abstention).
 *   - job: the job tier always uses the "decision" jobspec (a string
 *     LITERAL in the call below — the extractor requires a literal
 *     spec to map the trap to its contract, so the cascade cannot
 *     take a caller-supplied jobspec name). The agent's answer must
 *     carry its SELF-REPORTED confidence as a structured output
 *     field ({ choice, confidence, reason? } — see
 *     plugins/muse/jobspecs/decision.md), not vibes: the cascade
 *     reads the confidence field, it does not infer one. The same
 *     choice/confidence checks apply.
 *   - gate: the human's answer maps to { choice: answer,
 *     confidence: 1.0, tier: "gate" }, accepted VERBATIM even when
 *     it is not one of the options — a human may reject the framing,
 *     and that is a decision. If the gate trap itself throws there
 *     is no tier left to escalate to, so the cascade throws (the
 *     run fails loudly, with the attempt history in the message).
 *
 * The returned Decision carries the deciding tier AND the full
 * attempt history: one entry per tier the cascade evaluated, in
 * order, up to and including the deciding tier — a tier with no
 * exec command is recorded "skipped", not silently omitted — each
 * with its result (choice + confidence) or its escalation reason.
 * A cascade result naming only the winning tier would hide the
 * escalation path; the audit value is the path.
 *
 * Context: spec.context reaches ONLY the job tier (as a structured
 * input field). DecideSpec and GateSpec have no context channel, so
 * the exec/decide/gate tiers receive the question and options
 * exactly as written — fold any context those tiers need into the
 * question text, and the inputs stay literally identical at every
 * tier.
 *
 * Extraction note: the extractor walks the workflow file and its
 * relative imports but EXCLUDES this module, so the trap calls
 * inside decisionCascade never extract on their own. A
 * decisionCascade(...) call in the workflow SYNTHESIZES the four
 * tier sites (see extract.ts) with the contracts from this file —
 * that is the only host support the helper needs, and the only
 * reason a workflow using decisionCascade must import it from
 * this module (not copy it). Consequence of the shared keys: a
 * workflow that calls decisionCascade AND a direct decide<Other>
 * (or a direct job<"decision"> with different types) hits the
 * usual one-key-one-contract extraction conflict — keep direct
 * decide/job calls in a cascade workflow on the cascade's types
 * (DecideTierResult / DecisionJobInput / DecisionJobResult).
 */

/** The tiers, cheap to expensive. */
export type DecisionTier = "exec" | "decide" | "job" | "gate";

/**
 * One tier's outcome in the attempt history. "decided" is the
 * winning tier; "below-threshold" / "abstained" / "error" are the
 * escalation reasons; "skipped" is a tier the cascade did not
 * attempt (the exec tier with no exec command in the spec).
 */
export type DecisionAttemptStatus = "decided" | "below-threshold" | "abstained" | "error" | "skipped";

export interface DecisionAttempt {
  tier: DecisionTier;
  status: DecisionAttemptStatus;
  choice?: string;
  confidence?: number;
  /** What happened: the outcome note, or the escalation reason. */
  reason: string;
}

/**
 * The canonical Decision shape (BRA-47): the choice, its
 * confidence (0–1), the tier that decided, the question + options
 * it decided between, and the full attempt history (every tier
 * evaluated, in order, with its result or its escalation reason).
 * All plain JSON types, so the first-run gate can extract its
 * schema from this interface.
 */
export interface Decision {
  choice: string;
  confidence: number;
  tier: DecisionTier;
  question: string;
  options: string[];
  attempts: DecisionAttempt[];
}

/**
 * What the decide tier returns. Structurally the local model's
 * { choice, confidence } (decision-model.ts DecisionResult) — a
 * separate name here because this is the cascade tier's contract
 * (the module's type, extractable from this file), not the model's
 * return type. Keep the two shapes aligned.
 */
export interface DecideTierResult {
  choice: string;
  confidence: number;
}

/** Input to the "decision" jobspec: the question, the options, and the structured context. */
export interface DecisionJobInput {
  question: string;
  options: string[];
  context?: string;
}

/**
 * What the "decision" jobspec returns: the agent's choice, its
 * SELF-REPORTED confidence (a structured output field — the
 * jobspec requires it; the cascade never infers a confidence),
 * and a brief reason.
 */
export interface DecisionJobResult {
  choice: string;
  confidence: number;
  reason?: string;
}

/** Per-tier stop thresholds (the gate needs none — see above). */
export interface DecisionThresholds {
  exec?: number;
  decide?: number;
  job?: number;
}

/**
 * One decision spec, run through the tiers. question + options are
 * the same inputs at every tier. exec is the cheap tier's command
 * (absent: the exec tier is skipped). threshold is the fallback
 * for any tier without its own entry in thresholds; a tier with
 * neither fails loudly before any trap fires.
 */
export interface DecisionSpec {
  question: string;
  options: string[];
  context?: string;
  exec?: ExecSpec;
  threshold?: number;
  thresholds?: DecisionThresholds;
}

/** One tier's outcome before the threshold is applied. */
type TierOutcome =
  | { kind: "answer"; choice: string; confidence: number }
  | { kind: "abstain"; reason: string }
  | { kind: "error"; reason: string };

function truncateReason(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/**
 * Shared choice/confidence validation for the exec, decide, and job
 * tiers: the answer must be an object with a string choice that is
 * one of the options and a finite confidence in [0, 1]. Anything
 * else is an ABSTENTION — the tier produced no usable decision —
 * with the precise reason, never a low-confidence choice.
 */
function checkTierChoice(value: unknown, options: string[], tier: string): TierOutcome {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { kind: "abstain", reason: `${tier} returned a non-object decision (${truncateReason(JSON.stringify(value) ?? String(value), 120)})` };
  }
  const choice = (value as { choice?: unknown }).choice;
  const confidence = (value as { confidence?: unknown }).confidence;
  if (typeof choice !== "string" || !choice) {
    return { kind: "abstain", reason: `${tier} returned no usable choice (${truncateReason(JSON.stringify(value) ?? String(value), 120)})` };
  }
  if (!options.includes(choice)) {
    return { kind: "abstain", reason: `${tier} returned choice ${JSON.stringify(choice)} which is not one of the options ${JSON.stringify(options)}` };
  }
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return { kind: "abstain", reason: `${tier} returned choice ${JSON.stringify(choice)} with confidence ${String(confidence)} outside [0, 1]` };
  }
  return { kind: "answer", choice, confidence };
}

function tierError(tier: string, e: unknown): TierOutcome {
  // A throw crossing the resume boundary may arrive rehydrated as a
  // plain { name, message } record, not an Error instance — read the
  // message off either shape.
  const msg =
    e instanceof Error
      ? e.message
      : typeof e === "object" && e !== null && typeof (e as { message?: unknown }).message === "string"
        ? (e as { message: string }).message
        : String(e);
  return { kind: "error", reason: `${tier} trap threw: ${msg}` };
}

/** exec tier: stdout must be exactly one JSON { choice, confidence }. */
function execTier(cmd: ExecSpec, options: string[]): TierOutcome {
  let r: ExecResult;
  try {
    r = exec(cmd);
  } catch (e) {
    return tierError("exec", e);
  }
  if (r.exitCode !== 0) {
    return { kind: "error", reason: `exec exited ${r.exitCode}${r.stderr ? `: ${truncateReason(r.stderr.trim(), 200)}` : ""}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.stdout.trim());
  } catch {
    return { kind: "abstain", reason: `exec stdout did not parse as JSON {choice, confidence} (stdout: ${truncateReason(r.stdout.trim(), 120) || "(empty)"})` };
  }
  return checkTierChoice(parsed, options, "exec");
}

/** decide tier: the decide trap (the local model), same checks. */
function decideTier(question: string, options: string[]): TierOutcome {
  let r: DecideTierResult;
  try {
    r = decide<DecideTierResult>({ question, options });
  } catch (e) {
    return tierError("decide", e);
  }
  return checkTierChoice(r, options, "decide");
}

/**
 * job tier: the "decision" jobspec — the spec name is a string
 * LITERAL (the extractor requires a literal to map the trap to its
 * contract; a caller-supplied jobspec name cannot extract).
 */
function jobTier(question: string, options: string[], context: string | undefined): TierOutcome {
  let r: DecisionJobResult;
  try {
    r = job<DecisionJobInput, DecisionJobResult>({
      spec: "decision",
      input: { question, options, ...(context !== undefined ? { context } : {}) },
    });
  } catch (e) {
    return tierError("job", e);
  }
  return checkTierChoice(r, options, "job");
}

/**
 * gate tier: the human's answer, confidence 1.0, accepted verbatim
 * even when it is not one of the options.
 */
function gateTier(question: string, options: string[]): TierOutcome {
  let r: GateResult;
  try {
    r = gate({ question, options });
  } catch (e) {
    return tierError("gate", e);
  }
  return { kind: "answer", choice: r.answer, confidence: 1.0 };
}

/**
 * The stop threshold for one tier: its own entry in
 * spec.thresholds, else the spec-wide threshold. Missing or out of
 * [0, 1] is a spec error, loud, before any trap fires (the caller
 * in decisionCascade validates every enabled tier up front).
 */
function decisionThreshold(spec: DecisionSpec, tier: "exec" | "decide" | "job"): number {
  const t = spec.thresholds?.[tier] ?? spec.threshold;
  if (t === undefined) {
    throw new Error(
      `decisionCascade: no threshold for the ${tier} tier — set thresholds.${tier} or threshold in the decision spec (thresholds are per-tier: confidence is not comparable across tiers, so there is no default)`,
    );
  }
  if (typeof t !== "number" || !Number.isFinite(t) || t < 0 || t > 1) {
    throw new Error(`decisionCascade: threshold for the ${tier} tier must be a number in [0, 1] (got ${String(t)})`);
  }
  return t;
}

/** Spec validation, up front: loud before any trap fires. */
function validateDecisionSpec(spec: DecisionSpec): void {
  if (typeof spec.question !== "string" || !spec.question) {
    throw new Error("decisionCascade: spec.question must be a non-empty string");
  }
  if (!Array.isArray(spec.options) || spec.options.length === 0) {
    throw new Error("decisionCascade: spec.options must be a non-empty array of option strings");
  }
  if (spec.options.some((o) => typeof o !== "string" || !o)) {
    throw new Error("decisionCascade: every spec.options entry must be a non-empty string");
  }
  decisionThreshold(spec, "decide");
  decisionThreshold(spec, "job");
  if (spec.exec) decisionThreshold(spec, "exec");
}

/**
 * Run one decision spec through the tiers cheap to expensive
 * (exec -> decide -> job -> gate), same inputs at every tier,
 * stopping at the first tier at or above its threshold. Escalates
 * on low confidence, abstention, or error; the gate is terminal
 * (confidence 1.0). The returned Decision carries the deciding
 * tier and the full attempt history.
 */
export function decisionCascade(spec: DecisionSpec): Decision {
  validateDecisionSpec(spec);
  const attempts: DecisionAttempt[] = [];
  const finish = (choice: string, confidence: number, tier: DecisionTier): Decision => ({
    choice,
    confidence,
    tier,
    question: spec.question,
    options: spec.options,
    attempts,
  });
  // One tier's outcome against its threshold: returns the deciding
  // choice, or null (recorded, escalate to the next tier).
  const settle = (tier: DecisionTier, out: TierOutcome, threshold: number): { choice: string; confidence: number } | null => {
    if (out.kind === "answer") {
      if (out.confidence >= threshold) {
        attempts.push({ tier, status: "decided", choice: out.choice, confidence: out.confidence, reason: `confidence ${out.confidence} at or above ${tier} threshold ${threshold}` });
        return { choice: out.choice, confidence: out.confidence };
      }
      attempts.push({ tier, status: "below-threshold", choice: out.choice, confidence: out.confidence, reason: `confidence ${out.confidence} below ${tier} threshold ${threshold}` });
      return null;
    }
    if (out.kind === "abstain") {
      attempts.push({ tier, status: "abstained", reason: out.reason });
      return null;
    }
    attempts.push({ tier, status: "error", reason: out.reason });
    return null;
  };

  if (!spec.exec) {
    attempts.push({ tier: "exec", status: "skipped", reason: "no exec command in spec — the exec tier is skipped, not attempted" });
  } else {
    const won = settle("exec", execTier(spec.exec, spec.options), decisionThreshold(spec, "exec"));
    if (won) return finish(won.choice, won.confidence, "exec");
  }
  const decided = settle("decide", decideTier(spec.question, spec.options), decisionThreshold(spec, "decide"));
  if (decided) return finish(decided.choice, decided.confidence, "decide");
  const jobbed = settle("job", jobTier(spec.question, spec.options, spec.context), decisionThreshold(spec, "job"));
  if (jobbed) return finish(jobbed.choice, jobbed.confidence, "job");
  // The gate is terminal: confidence 1.0 meets any threshold <= 1.
  const gated = settle("gate", gateTier(spec.question, spec.options), 1.0);
  if (gated) return finish(gated.choice, gated.confidence, "gate");
  // No tier left: the gate trap itself threw.
  throw new Error(
    `decisionCascade: the gate tier failed (${attempts[attempts.length - 1]?.reason ?? "unknown"}) — no decision; attempts: ${JSON.stringify(attempts)}`,
  );
}
