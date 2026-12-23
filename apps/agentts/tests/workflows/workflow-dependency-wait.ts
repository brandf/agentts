// Dependency-wait trap test workflow (PM 2026-12-23e
// slice 6). Modes: produce (putArtifact "dep-report"
// twice — versions 1 and 2, the cross-run producer),
// produce-gated (puts, then parks at a gate — the
// kill leg's producer, first in queue order), fail
// (throws — a run that settles failed), basic/mock
// (wait on the producer run done + artifact version>=2:
// satisfied cross-run), failed (wait on the failed run
// done: failed named at once), timeout (missing run +
// missing artifact: bound expires named, polls
// bounded), hostile (battery of refused specs caught by
// name around a clean wait), direct-hostile (direct
// trap() garbage caught), kill (long wait on the
// gate-held producer, driver SIGKILLed mid-wait —
// gate answered while dead, restart drives the
// producer done first (queue order) then resumes the
// waiter's journaled deadline, satisfied, once).
import {
  dependencyWait,
  gate,
  putArtifact,
  type DependencyWaitResult,
  type DependencyWaitSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DepReport {
  title: string;
  score: number;
}
export interface DependencyWaitInput {
  mode: string;
  label: string;
  producerRunId: string;
  failedRunId: string;
}
export interface DependencyWaitOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { reason?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.reason ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: DependencyWaitResult): string {
  const deps = r.dependencies
    .map((d) => `${d.kind}:${d.id}:${d.desired}:is=${d.state}` +
      `:sat=${d.satisfied}:fail=${d.failed}:v=${d.version}`)
    .join(",");
  return `${r.name}:${r.reason}:satisfied=${r.satisfied}` +
    `:failed=${r.failed}:timedOut=${r.timedOut}` +
    `:polls=${r.polls}:waited=${r.waitedMs}:[${deps}]`;
}

export default function run(input: DependencyWaitInput): DependencyWaitOut {
  const lines: string[] = [];
  if (input.mode === "produce") {
    const v1 = putArtifact<DepReport>({
      name: "dep-report", value: { title: "first", score: 1 },
    });
    const v2 = putArtifact<DepReport>({
      name: "dep-report", value: { title: "second", score: 2 },
    });
    lines.push(`produced v${v1.version} v${v2.version}`);
    return { value: `produce:v${v1.version},v${v2.version}`, lines };
  }
  if (input.mode === "produce-gated") {
    const v1 = putArtifact<DepReport>({
      name: "dep-report", value: { title: "first", score: 1 },
    });
    const v2 = putArtifact<DepReport>({
      name: "dep-report", value: { title: "second", score: 2 },
    });
    const g = gate({ question: "finish producer?" });
    lines.push(`produced v${v1.version} v${v2.version} gate=${g.answer}`);
    return { value: `produce-gated:v${v1.version},v${v2.version}:${g.answer}`, lines };
  }
  if (input.mode === "fail") {
    throw new Error("producer blew up on purpose");
  }
  if (input.mode === "basic" || input.mode === "mock") {
    // Cross-run: the producer run already settled done
    // and published dep-report v2 in another drive.
    const r = dependencyWait({
      name: "basic", timeoutMs: 5000, pollMs: 50,
      dependencies: [
        { kind: "run", runId: input.producerRunId },
        { kind: "artifact", artifact: "dep-report", version: 2 },
      ],
    });
    lines.push(describe(r));
    return { value: `${input.mode}:${describe(r)}`, lines };
  }
  if (input.mode === "failed") {
    // The named run settled failed; waiting for done can
    // never satisfy — failed named at once, no timeout.
    const r = dependencyWait({
      name: "doomed", timeoutMs: 30000, pollMs: 50,
      dependencies: [{ kind: "run", runId: input.failedRunId, state: "done" }],
    });
    lines.push(describe(r));
    return { value: `failed:${describe(r)}`, lines };
  }
  if (input.mode === "timeout") {
    const r = dependencyWait({
      name: "still", timeoutMs: 400, pollMs: 100,
      dependencies: [
        { kind: "run", runId: "never-submitted-run" },
        { kind: "artifact", artifact: "never-published", version: 3 },
      ],
    });
    lines.push(describe(r));
    return { value: `timeout:${describe(r)}`, lines };
  }
  if (input.mode === "hostile") {
    const ok = [{ kind: "artifact", artifact: "dep-report" }] as DependencyWaitSpec["dependencies"];
    lines.push(attempt("deps-empty", () => dependencyWait(
      { name: "h1", dependencies: [], timeoutMs: 100 })));
    lines.push(attempt("deps-oversized", () => dependencyWait(
      { name: "h2", timeoutMs: 100,
        dependencies: Array.from({ length: 33 }, (_, i) =>
          ({ kind: "artifact", artifact: `a${i}` })) as DependencyWaitSpec["dependencies"] })));
    lines.push(attempt("deps-duplicate", () => dependencyWait(
      { name: "h3", timeoutMs: 100, dependencies: [
        { kind: "run", runId: input.producerRunId },
        { kind: "run", runId: input.producerRunId, state: "queued" }] })));
    lines.push(attempt("self-dependency", () => dependencyWait(
      { name: "h4", timeoutMs: 100,
        dependencies: [{ kind: "run", runId: input.label }] })));
    lines.push(attempt("bad-kind", () => dependencyWait(
      { name: "h5", timeoutMs: 100,
        dependencies: [{ kind: "file", artifact: "dep-report" }] as unknown as DependencyWaitSpec["dependencies"] })));
    lines.push(attempt("bad-run-id", () => dependencyWait(
      { name: "h6", timeoutMs: 100,
        dependencies: [{ kind: "run", runId: "../escape" }] })));
    lines.push(attempt("bad-state", () => dependencyWait(
      { name: "h7", timeoutMs: 100,
        dependencies: [{ kind: "run", runId: input.producerRunId, state: "finished" }] as unknown as DependencyWaitSpec["dependencies"] })));
    lines.push(attempt("bad-artifact", () => dependencyWait(
      { name: "h8", timeoutMs: 100,
        dependencies: [{ kind: "artifact", artifact: "../escape" }] })));
    lines.push(attempt("version-zero", () => dependencyWait(
      { name: "h9", timeoutMs: 100,
        dependencies: [{ kind: "artifact", artifact: "dep-report", version: 0 }] })));
    lines.push(attempt("version-fraction", () => dependencyWait(
      { name: "h10", timeoutMs: 100,
        dependencies: [{ kind: "artifact", artifact: "dep-report", version: 1.5 }] })));
    lines.push(attempt("timeout-neg", () => dependencyWait(
      { name: "h11", dependencies: ok, timeoutMs: -1 })));
    lines.push(attempt("timeout-over", () => dependencyWait(
      { name: "h12", dependencies: ok, timeoutMs: 60001 })));
    lines.push(attempt("poll-zero", () => dependencyWait(
      { name: "h13", dependencies: ok, timeoutMs: 100, pollMs: 0 })));
    lines.push(attempt("poll-over", () => dependencyWait(
      { name: "h14", dependencies: ok, timeoutMs: 100, pollMs: 5001 })));
    lines.push(attempt("secret-name", () => dependencyWait(
      { name: "apiKey", dependencies: ok, timeoutMs: 100 })));
    lines.push(attempt("secret-field", () => dependencyWait({
      name: "h15", dependencies: ok, timeoutMs: 100, password: "y",
    } as unknown as DependencyWaitSpec)));
    lines.push(attempt("secret-dep-field", () => dependencyWait(
      { name: "h16", timeoutMs: 100, dependencies: [
        { kind: "run", runId: input.producerRunId, apiToken: "y" }] } as unknown as DependencyWaitSpec)));
    lines.push(attempt("secret-artifact", () => dependencyWait(
      { name: "h17", timeoutMs: 100,
        dependencies: [{ kind: "artifact", artifact: "apiKey" }] })));
    lines.push(attempt("unknown-field", () => dependencyWait({
      name: "h18", dependencies: ok, timeoutMs: 100, retries: 3,
    } as unknown as DependencyWaitSpec)));
    const clean = dependencyWait({
      name: "hostile", timeoutMs: 2000, pollMs: 50,
      dependencies: [
        { kind: "run", runId: input.producerRunId },
        { kind: "artifact", artifact: "dep-report", version: 2 },
      ],
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<DependencyWaitSpec, DependencyWaitResult>("dependencyWait", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DependencyWaitSpec, DependencyWaitResult>("dependencyWait", {
        name: "d1", timeoutMs: 100, apiToken: "y",
        dependencies: [{ kind: "artifact", artifact: "dep-report" }],
      })));
    lines.push(attempt("direct-bad-timeout", () =>
      trap<DependencyWaitSpec, DependencyWaitResult>("dependencyWait", {
        name: "d2", timeoutMs: 999999,
        dependencies: [{ kind: "artifact", artifact: "dep-report" }],
      })));
    lines.push(attempt("direct-self", () =>
      trap<DependencyWaitSpec, DependencyWaitResult>("dependencyWait", {
        name: "d3", timeoutMs: 100,
        dependencies: [{ kind: "run", runId: input.label }],
      })));
    const clean = dependencyWait({
      name: "direct", timeoutMs: 2000,
      dependencies: [{ kind: "artifact", artifact: "dep-report", version: 2 }],
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    // Long bound on the gate-held producer (artifact
    // already v2, run not done): the driver is
    // SIGKILLed mid-wait, the gate is answered while
    // it is dead, restart drives the producer done
    // first (queue order) and resumes the deadline.
    const r = dependencyWait({
      name: "kill", timeoutMs: 30000, pollMs: 100,
      dependencies: [
        { kind: "run", runId: input.producerRunId },
        { kind: "artifact", artifact: "dep-report", version: 2 },
      ],
    });
    lines.push(describe(r));
    return { value: `kill:${describe(r)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
