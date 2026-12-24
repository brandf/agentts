// Dynamic fanout / Send test workflow (next-slices slice 7).
//
// Modes (input.mode):
//   collect     — branch count/inputs from runtime data: an exec
//                 prints the plan JSON (the "agent output"), the
//                 workflow parses it and fans out one child run
//                 per item via the branch-function form,
//                 collect-errors, maxParallel 2; one child fails,
//                 the other outcomes survive in input order.
//   send        — child-workflow form fanout<In, Out>(items,
//                 "./workflow-fanout-child.ts"), collect-errors.
//   send-values — child-workflow form, fail-fast success: bare
//                 branch results in input order.
//   failfast    — [bad, sibling, later1, later2] exec branches,
//                 maxParallel 2, fail-fast: bad throws named,
//                 sibling cancelled, later wave never starts.
//   continue    — partialFailure "continue" (alias of
//                 collect-errors, journaled normalized).
//   empty       — [] in both forms is [], nothing spawns.
//   nested      — a fanout inside a fanout branch.
//   hostile     — invalid fanouts refused named FanoutRefusal
//                 before anything spawns (counter untouched),
//                 direct-trap marker garbage refused by the host,
//                 then a clean fanout proves recovery.
//   kill        — three child branches; the middle child waits
//                 for a release file before its append — the
//                 driver is SIGKILLed mid-fanout, the test
//                 creates the release file, and the restart must
//                 complete each branch exactly once.
//   namespace   — child branches storePut; the children inherit
//                 the parent's namespace.
//   mock        — exec branches + child-workflow form under the
//                 mock adapter (marker trap host-owned).
//   parallel    — rendezvous: 4 collect branches each mark
//                 started, then wait until ALL 4 marks exist
//                 before appending done; one then throws. A
//                 sequential driver can never pass (branch 1
//                 waits for branches that never start) — this
//                 is the overlap proof, no timing involved.
//   parallel-bound — maxParallel 2, 4 branches rendezvous in
//                 pairs, appending start/end around the wait:
//                 wave 2 starts only after wave 1 ends.
declare function trap<I, O>(type: string, arg: unknown): O;
import { exec, fanout, run as runChild } from "../../src/agentts";
import type { FanoutMarkerResult, FanoutMarkerSpec } from "../../src/agentts";
import type {
  FanoutChildInput,
  FanoutChildResult,
} from "./workflow-fanout-child";

export interface FanoutItem {
  id: string;
  n: number;
  fail?: boolean;
}

export interface FanoutInput {
  mode: string;
  counterFile: string;
  items?: FanoutItem[];
}

export interface FanoutResult {
  value: string;
  lines: string[];
  caught: string;
  notes: string[];
}

const APPEND = 'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"';

function appendExec(counterFile: string, label: string): string {
  const r = exec({ cmd: "sh", args: ["-c", APPEND, "sh", counterFile, label] });
  if (r.exitCode !== 0) throw new Error(`append exec failed for ${label}: exit ${r.exitCode}`);
  return r.stdout.trim();
}

function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const m = (error as { message?: unknown }).message;
    if (typeof m === "string") return m;
  }
  return JSON.stringify(error) ?? String(error);
}

function childInputs(input: FanoutInput, items: FanoutItem[]): FanoutChildInput[] {
  const out: FanoutChildInput[] = [];
  for (const item of items) {
    out.push({
      id: item.id,
      counterFile: input.counterFile,
      n: item.n,
      ...(item.fail === true ? { fail: true } : {}),
    });
  }
  return out;
}

export default function run(input: FanoutInput): FanoutResult {
  const out: FanoutResult = { value: "", lines: [], caught: "", notes: [] };
  const cf = input.counterFile;
  const items: FanoutItem[] = input.items ?? [];

  if (input.mode === "collect") {
    // The plan is runtime data: an exec (the stand-in agent)
    // decides how many branches there are and what they carry.
    const plan = exec({
      cmd: "sh",
      args: [
        "-c",
        `printf '%s' '[{"id":"a","n":1},{"id":"b","n":2},{"id":"c","n":3,"fail":true},{"id":"d","n":4}]'`,
      ],
    });
    const planned = JSON.parse(plan.stdout) as FanoutItem[];
    const outcomes = fanout(
      planned,
      (item) =>
        runChild<FanoutChildInput, FanoutChildResult>({
          workflow: "./workflow-fanout-child.ts",
          input: {
            id: item.id,
            counterFile: cf,
            n: item.n,
            ...(item.fail === true ? { fail: true } : {}),
          },
        }),
      { name: "collect-panel", maxParallel: 2 },
    );
    for (const o of outcomes) {
      out.lines.push(
        o.ok
          ? `${o.id}#${o.index} ok ${o.value.label}=${o.value.doubled}`
          : `${o.id}#${o.index} FAILED ${errorMessage(o.error)}`,
      );
    }
    out.value = `collect:${outcomes.length}`;
    return out;
  }

  if (input.mode === "send") {
    const outcomes = fanout<FanoutChildInput, FanoutChildResult>(
      childInputs(input, items),
      "./workflow-fanout-child.ts",
      { name: "send-panel", maxParallel: 2, partialFailure: "collect-errors" },
    );
    for (const o of outcomes) {
      out.lines.push(
        o.ok
          ? `${o.id}#${o.index} ok ${o.value.label}=${o.value.doubled}`
          : `${o.id}#${o.index} FAILED ${errorMessage(o.error)}`,
      );
    }
    out.value = `send:${outcomes.length}`;
    return out;
  }

  if (input.mode === "send-values") {
    const results = fanout<FanoutChildInput, FanoutChildResult>(
      childInputs(input, items),
      "./workflow-fanout-child.ts",
      { name: "send-values", partialFailure: "fail-fast" },
    );
    for (const r of results) {
      out.lines.push(`${r.id}#${r.index} = ${r.value.label}=${r.value.doubled}`);
    }
    out.value = `send-values:${results.length}`;
    return out;
  }

  if (input.mode === "failfast") {
    try {
      fanout(
        items,
        (item) => {
          const value = appendExec(cf, item.id);
          if (item.fail === true) throw new Error(`${item.id} variant exploded`);
          return value;
        },
        { name: "failfast-panel", maxParallel: 2, partialFailure: "fail-fast" },
      );
      out.lines.push("UNREACHABLE: fail-fast fanout returned");
    } catch (e) {
      const rec = e as { name?: string; message?: string };
      out.caught = `${rec.name ?? "Error"}: ${rec.message ?? String(e)}`;
    }
    out.value = "failfast-done";
    return out;
  }

  if (input.mode === "continue") {
    const outcomes = fanout(
      items,
      (item) => {
        const value = appendExec(cf, item.id);
        if (item.fail === true) throw new Error(`${item.id} exploded`);
        return value;
      },
      { name: "continue-panel", partialFailure: "continue" },
    );
    for (const o of outcomes) {
      out.lines.push(o.ok ? `${o.id} ok ${o.value}` : `${o.id} FAILED ${errorMessage(o.error)}`);
    }
    out.value = `continue:${outcomes.length}`;
    return out;
  }

  if (input.mode === "empty") {
    const fnOutcomes = fanout<never, string>([], () => "never");
    const sendResults = fanout<FanoutChildInput, FanoutChildResult>(
      [],
      "./workflow-fanout-child.ts",
      { name: "empty-send", partialFailure: "fail-fast" },
    );
    out.lines.push(`fn:${fnOutcomes.length}`, `send:${sendResults.length}`);
    out.value = "empty-done";
    return out;
  }

  if (input.mode === "nested") {
    const outcomes = fanout(
      items,
      (outer) => {
        const inner = fanout(
          [{ id: "x" }, { id: "y" }],
          (cell) => appendExec(cf, `${outer.id}/${cell.id}`),
          { name: "inner", partialFailure: "fail-fast" },
        );
        const values: string[] = [];
        for (const r of inner) values.push(r.value);
        return values.join("+");
      },
      { name: "outer", maxParallel: 1 },
    );
    for (const o of outcomes) {
      out.lines.push(o.ok ? `${o.id} ok ${o.value}` : `${o.id} FAILED ${errorMessage(o.error)}`);
    }
    out.value = `nested:${outcomes.length}`;
    return out;
  }

  if (input.mode === "kill") {
    const outcomes = fanout<FanoutChildInput, FanoutChildResult>(
      [
        { id: "fast", counterFile: cf, n: 1 },
        { id: "slow", counterFile: cf, n: 2, releaseFile: `${cf}-release` },
        { id: "last", counterFile: cf, n: 3 },
      ],
      "./workflow-fanout-child.ts",
      { name: "kill-panel", maxParallel: 3 },
    );
    for (const o of outcomes) {
      out.lines.push(o.ok ? `${o.id} ok ${o.value.doubled}` : `${o.id} FAILED ${errorMessage(o.error)}`);
    }
    out.value = `kill:${outcomes.length}`;
    return out;
  }

  if (input.mode === "namespace") {
    const outcomes = fanout<FanoutChildInput, FanoutChildResult>(
      [
        { id: "ns-a", counterFile: cf, n: 1, storeKey: "fanout/ns-a" },
        { id: "ns-b", counterFile: cf, n: 2, storeKey: "fanout/ns-b" },
      ],
      "./workflow-fanout-child.ts",
      { name: "namespace-panel" },
    );
    for (const o of outcomes) {
      out.lines.push(o.ok ? `${o.id} ok ${o.value.doubled}` : `${o.id} FAILED ${errorMessage(o.error)}`);
    }
    out.value = `namespace:${outcomes.length}`;
    return out;
  }

  if (input.mode === "mock") {
    const outcomes = fanout(
      items,
      (item, ctx) => {
        const r = exec({ cmd: "sh", args: ["-c", APPEND, "sh", cf, item.id] });
        return `${ctx.id}:${ctx.index}/${ctx.count}:exit${r.exitCode}`;
      },
      { name: "mock-panel" },
    );
    for (const o of outcomes) {
      out.lines.push(o.ok ? `${o.id} ok ${o.value}` : `${o.id} FAILED ${errorMessage(o.error)}`);
    }
    const sent = fanout<FanoutChildInput, FanoutChildResult>(
      childInputs(input, items),
      "./workflow-fanout-child.ts",
      { name: "mock-send", partialFailure: "fail-fast" },
    );
    for (const r of sent) out.lines.push(`send ${r.id} = ${r.value.doubled}`);
    out.value = `mock:${outcomes.length}+${sent.length}`;
    return out;
  }

  if (input.mode === "hostile") {
    const attempt = (label: string, fn: () => void): void => {
      try {
        fn();
        out.notes.push(`${label}:no-throw`);
      } catch (e) {
        const rec = e as { name?: string; message?: string };
        out.notes.push(`${label}:${rec.name ?? "Error"}:${rec.message ?? String(e)}`);
      }
    };
    const boom = (): string => appendExec(cf, "HOSTILE-RAN");
    const many: FanoutItem[] = [];
    for (let i = 0; i < 257; i++) many.push({ id: `v${i}`, n: i });
    const circular: Record<string, unknown> = { id: "circ" };
    circular.self = circular;
    attempt("non-array", () => fanout("nope" as never, boom));
    attempt("null-items", () => fanout(null as never, boom));
    attempt("over-max-branches", () =>
      fanout(items, boom, { maxBranches: 2 }),
    );
    attempt("over-hard-cap", () => fanout(many, boom));
    attempt("bad-policy", () =>
      fanout(items, boom, { partialFailure: "shrug" as never }),
    );
    attempt("unknown-option", () =>
      fanout(items, boom, { partialFailur: "fail-fast" } as never),
    );
    attempt("bad-name", () => fanout(items, boom, { name: "bad name" }));
    attempt("max-parallel-0", () => fanout(items, boom, { maxParallel: 0 }));
    attempt("max-branches-0", () => fanout(items, boom, { maxBranches: 0 }));
    attempt("max-branches-257", () => fanout(items, boom, { maxBranches: 257 }));
    attempt("duplicate-ids", () =>
      fanout([{ id: "dup", n: 1 }, { id: "dup", n: 2 }], boom),
    );
    attempt("duplicate-id-fn", () =>
      fanout(items, boom, { id: () => "same" }),
    );
    attempt("bad-id", () => fanout([{ id: "bad id!", n: 1 }], boom));
    attempt("id-fn-throws", () =>
      fanout(items, boom, {
        id: () => {
          throw new Error("id boom");
        },
      }),
    );
    attempt("branch-not-fn", () => fanout(items, 42 as never));
    attempt("empty-workflow", () => fanout(items, "" as never));
    attempt("undefined-item", () => fanout([undefined] as never, boom));
    attempt("function-item", () => fanout([() => 1] as never, boom));
    attempt("circular-item", () => fanout([circular] as never, boom));
    attempt("oversize-items", () => fanout(["x".repeat(1_100_000)], boom));
    attempt("options-null", () => fanout(items, boom, null as never));
    // Direct-trap marker garbage: the host must refuse, not just
    // the helper — and journal no fanout transition.
    attempt("direct-bad-op", () =>
      trap<FanoutMarkerSpec, FanoutMarkerResult>("fanout", { op: "wipe" as never, fanout: "x" }),
    );
    attempt("direct-dup-branch-ids", () =>
      trap<FanoutMarkerSpec, FanoutMarkerResult>("fanout", {
        op: "begin",
        fanout: "x",
        count: 2,
        policy: "collect-errors",
        branchIds: ["a", "a"],
      }),
    );
    attempt("direct-count-mismatch", () =>
      trap<FanoutMarkerSpec, FanoutMarkerResult>("fanout", {
        op: "begin",
        fanout: "x",
        count: 3,
        policy: "collect-errors",
        branchIds: ["a"],
      }),
    );
    attempt("direct-bad-policy", () =>
      trap<FanoutMarkerSpec, FanoutMarkerResult>("fanout", {
        op: "begin",
        fanout: "x",
        count: 0,
        policy: "shrug",
        branchIds: [],
      }),
    );
    attempt("direct-over-cap", () =>
      trap<FanoutMarkerSpec, FanoutMarkerResult>("fanout", {
        op: "begin",
        fanout: "x",
        count: 257,
        policy: "collect-errors",
        branchIds: [],
      }),
    );
    attempt("direct-bad-index", () =>
      trap<FanoutMarkerSpec, FanoutMarkerResult>("fanout", {
        op: "branch-ok",
        fanout: "x",
        branchId: "a",
        index: 999,
      }),
    );
    attempt("direct-done-counts", () =>
      trap<FanoutMarkerSpec, FanoutMarkerResult>("fanout", {
        op: "done",
        fanout: "x",
        succeeded: 200,
        failed: 100,
      }),
    );
    attempt("direct-unknown-field", () =>
      trap<FanoutMarkerSpec, FanoutMarkerResult>("fanout", {
        op: "done",
        fanout: "x",
        succeeded: 1,
        failed: 0,
        bogus: true,
      } as never),
    );
    // Clean recovery: one real branch proves the refusals left
    // nothing wedged.
    const clean = fanout([{ id: "clean", n: 7 }], (item) => appendExec(cf, item.id), {
      name: "clean-panel",
    });
    out.value = `hostile-done:${clean.length}:${clean[0].ok ? clean[0].value : "failed"}`;
    return out;
  }

  if (input.mode === "parallel" || input.mode === "parallel-bound") {
    const bound = input.mode === "parallel-bound";
    const marks = `${cf}.marks`;
    const outcomes = fanout(
      items,
      (item, ctx) => {
        // Rendezvous exec: mark started, wait for the whole
        // wave's marks (all branches, or the maxParallel pair),
        // then append. Bounded wait so a sequential driver
        // fails named instead of hanging the suite.
        const need = bound ? 2 : items.length;
        const script = bound
          ? 'mkdir -p "$1"; printf "start-%s\\n" "$2" >> "$4"; touch "$1/$2"; i=0; while [ ! -e "$1/$3" ]; do i=$((i+1)); if [ $i -gt 600 ]; then echo rendezvous-timeout >&2; exit 3; fi; sleep 0.05; done; printf "end-%s\\n" "$2" >> "$4"; printf "%s" "$2"'
          : 'mkdir -p "$1"; touch "$1/$2"; i=0; while [ "$(ls "$1" | wc -l)" -lt "$3" ]; do i=$((i+1)); if [ $i -gt 600 ]; then echo rendezvous-timeout >&2; exit 3; fi; sleep 0.05; done; printf "%s\\n" "$2" >> "$4"; printf "%s" "$2"';
        const pair = items[ctx.index ^ 1]?.id ?? item.id;
        const r = exec({
          cmd: "sh",
          args: ["-c", script, "sh", marks, item.id, bound ? pair : String(need), cf],
        });
        if (r.exitCode !== 0) {
          throw new Error(`branch ${item.id} rendezvous failed: exit ${r.exitCode} ${(r.stderr ?? "").trim()}`);
        }
        if (item.fail === true) throw new Error(`${item.id} exploded after rendezvous`);
        return r.stdout.trim();
      },
      { name: bound ? "parallel-bound-panel" : "parallel-panel", maxParallel: bound ? 2 : items.length },
    );
    for (const o of outcomes) {
      out.lines.push(o.ok ? `${o.id} ok ${o.value}` : `${o.id} FAILED ${errorMessage(o.error)}`);
    }
    out.value = `${input.mode}:${outcomes.length}`;
    return out;
  }

  out.value = `unknown-mode:${input.mode}`;
  return out;
}
