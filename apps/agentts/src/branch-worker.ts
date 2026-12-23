#!/usr/bin/env bun
/**
 * Fork-branch worker (fanout-parallel slice): one OS process per
 * concurrently driven collect-errors fork branch.
 *
 * The host drive loop is synchronous throughout (spawnSync C-host
 * slices, blocking adapter answers), so true branch concurrency
 * cannot come from interleaving inside one process — a branch
 * blocked in an exec/job/sleep trap holds the whole drive. The
 * bounded concurrent driver in host.ts (doAllJoin) therefore
 * spawns one of these workers per branch, up to the fork width
 * (the fanout/matrix maxParallel wave) and a hard worker cap,
 * and blocks polling their result files. Each worker builds a
 * fresh Host over the SAME stateDir/namespace/adapter the parent
 * drives with and runs exactly one branch (startBranch +
 * driveToCompletion) through Host.driveForkBranch.
 *
 * Why this is safe to run N-wide: every piece of branch state is
 * already per-run on disk — journal file, run entry, blob/
 * checkpoint chain, slice files — and the shared files are
 * already cross-process safe (queue.json + store writes under
 * the queue lock, frozen copies / trap-cache / keyframes
 * content-addressed, cost-actuals append-only). The parent
 * process stays the only writer of the parent run; workers write
 * only their branch subtree. Exactly-once on a SIGKILL restart
 * is the fork journal's, unchanged: a re-driven branch replays
 * its recorded trap answers instead of re-dispatching effects.
 *
 * Protocol: argv[2] is a spec JSON file the parent wrote under
 * slices/ (see BranchWorkerSpec in host.ts). The worker writes
 * its result JSON ({ rc } or { error: { name, message } })
 * atomically to spec.resultPath as its last act, after flushing
 * async journal buffers; the parent polls for that file. A
 * worker that dies without a result file is detected by pid
 * liveness and reported named by the parent — never silently
 * treated as a completed branch.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { Host, flushNotifications, type BranchWorkerSpec } from "./host";

async function main(): Promise<void> {
  const specPath = process.argv[2];
  if (!specPath) throw new Error("branch-worker: missing spec file argument");
  const spec = JSON.parse(fs.readFileSync(specPath, "utf8")) as BranchWorkerSpec;
  let result: { rc: number } | { error: { name: string; message: string } };
  try {
    const adapter = await Host.loadAdapter(spec.adapterName);
    const host = new Host({
      stateDir: spec.stateDir,
      namespace: spec.namespace,
      adapter,
      clock: spec.clock,
      initialTime: spec.initialTimeMs,
      workersConfig: spec.workersConfig,
      maxRepairAttempts: spec.maxRepairAttempts,
      maxDecisionsPerSec: spec.maxDecisionsPerSec,
      workflowRegistryDir: spec.workflowRegistryDir,
      hostPath: spec.hostPath,
    });
    try {
      const rc = host.driveForkBranch(spec);
      result = { rc };
    } finally {
      // Async durability: this process's buffered branch journal
      // lines must reach disk before the parent reads the branch
      // record (query aggregation, recorded-answer replay). A
      // flush failure is loud, not swallowed into a clean rc.
      host.flushDurability();
    }
  } catch (e) {
    result = {
      error: {
        name: e instanceof Error ? e.name : "Error",
        message: e instanceof Error ? e.message : String(e),
      },
    };
  }
  // Event POSTs are best-effort (the journal is the record);
  // cap the flush so an unreachable worker server cannot hold
  // the branch (and the join) hostage for the fetch timeout.
  await Promise.race([
    flushNotifications(),
    new Promise((resolve) => setTimeout(resolve, 500)),
  ]);
  const tmp = `${spec.resultPath}.tmp-${process.pid}`;
  fs.mkdirSync(path.dirname(spec.resultPath), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(result));
  fs.renameSync(tmp, spec.resultPath);
}

await main();
