// Versioning patch + continue-as-new + search attributes
// test workflow (backlog slice 19). Modes:
//  - "branch": patched("v2-scoring") picks new/old branch
//    exec; fresh run = new, replay/fork of pre-patch
//    history = old (see workflow-versioning-legacy.ts).
//  - "version": getVersion("scoring", -1, 2) twice — same
//    recorded version, one marker.
//  - "deprecate": deprecatePatch + unconditional new exec.
//  - "old-then-deprecate": patched() then deprecatePatch()
//    in try/catch — fresh ok, old lineage refused named.
//  - "search": upsert attributes, update + delete, return
//    the full map as JSON.
//  - "can": exec gen-<n>, continueAsNew with n+1 until
//    n=2, then final. Successor inherits attributes with
//    a generation override.
//  - "can-then-trap": continueAsNew, then an exec trap —
//    refused named ContinueAsNewRefusal, never runs.
//  - "can-bad-input": continueAsNew with an input the
//    successor entry refuses — catchable, no successor,
//    run recovers with an exec.
//  - "hostile": bad change ids/bounds, bad attribute
//    keys/values, missing successor workflow, direct-trap
//    garbage — all refused named, nothing enqueued.
//  - "kill": patched + upsert, then a slow exec — driver
//    SIGKILLed mid-exec cross-shift; restart keeps the
//    marker + attributes and finishes exactly once.
//  - "mock-pure": patched + upsert, no exec — mock proves
//    the host-owned lifecycle trap.
//  - "can-state": setRunState, continueAsNew — successor
//    getRunState observes the carried document + its input,
//    bumps it, continues again; gen2 reads the bumped doc.
//  - "can-state-override" / "can-state-clear": spec.runState
//    replaces / clears the carried document.
//  - "can-state-hostile": garbage spec/runState/direct-trap
//    refused named, no successor.
//  - "can-kill": CAN into a slow successor — driver SIGKILLed
//    mid-successor cross-shift; exactly one successor, state
//    intact, old run closed named once.
//  - "mock-can-state": state carry, no exec — mock host-owned.
declare function trap<I, O>(type: string, arg: unknown): O;
import {
  continueAsNew,
  deprecatePatch,
  exec,
  getRunState,
  getVersion,
  patched,
  setRunState,
  upsertSearchAttributes,
} from "../../src/agentts";
import type { LifecycleResult, LifecycleSpec } from "../../src/agentts";

export interface VersioningInput {
  mode: string;
  counterFile: string;
  n: number;
}

export interface VersioningResult {
  value: string;
  errorName: string;
  errorMessage: string;
  notes: string[];
}

function blank(): VersioningResult {
  return { value: "", errorName: "", errorMessage: "", notes: [] };
}

function append(counterFile: string, label: string): string {
  const r = exec({
    cmd: "sh",
    args: ["-c", 'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"', "sh", counterFile, label],
  });
  return r.stdout;
}

function appendSlow(counterFile: string, label: string): string {
  const r = exec({
    cmd: "sh",
    args: [
      "-c",
      'printf "%s\\n" "$2" >> "$1"; sleep 3; printf "%s" "$2"',
      "sh",
      counterFile,
      label,
    ],
  });
  return r.stdout;
}

export default function run(input: VersioningInput): VersioningResult {
  const out = blank();
  const cf = input.counterFile;
  const attempt = (label: string, fn: () => void): void => {
    try {
      fn();
      out.notes.push(`${label}:no-throw`);
    } catch (e) {
      const rec = e as { name?: string; message?: string };
      out.notes.push(`${label}:${rec.name ?? "Error"}:${rec.message ?? String(e)}`);
    }
  };
  try {
    if (input.mode === "branch") {
      const isNew = patched("v2-scoring");
      out.value = append(cf, isNew ? "new-branch" : "old-branch");
      return out;
    }
    if (input.mode === "version") {
      const v1 = getVersion("scoring", -1, 2);
      const v2 = getVersion("scoring", -1, 2);
      out.value = `${v1}/${v2}`;
      return out;
    }
    if (input.mode === "deprecate") {
      deprecatePatch("v2-scoring");
      out.value = append(cf, "deprecated-new");
      return out;
    }
    if (input.mode === "old-then-deprecate") {
      const isNew = patched("v2-scoring");
      attempt("deprecate", () => deprecatePatch("v2-scoring"));
      out.value = append(cf, isNew ? "new-branch" : "old-branch");
      return out;
    }
    if (input.mode === "search") {
      upsertSearchAttributes({
        team: "platform",
        attempt: 2,
        tags: ["a", "b"],
        urgent: true,
      });
      const attrs = upsertSearchAttributes({ attempt: 3, urgent: null });
      append(cf, "searched");
      out.value = JSON.stringify(attrs);
      return out;
    }
    if (input.mode === "can") {
      append(cf, `gen-${input.n}`);
      if (input.n < 2) {
        const next = continueAsNew<VersioningInput>({
          input: { mode: "can", counterFile: cf, n: input.n + 1 },
          searchAttributes: { generation: input.n + 1 },
        });
        out.value = `continued:${next.successorRunId}:${next.generation}`;
        return out;
      }
      out.value = `final-${input.n}`;
      return out;
    }
    if (input.mode === "can-then-trap") {
      const next = continueAsNew<VersioningInput>({
        input: { mode: "can", counterFile: cf, n: 2 },
      });
      attempt("after-can-exec", () => append(cf, "after-can"));
      attempt("second-can", () =>
        continueAsNew<VersioningInput>({
          input: { mode: "can", counterFile: cf, n: 2 },
        }),
      );
      out.value = `continued:${next.successorRunId}:${next.generation}`;
      return out;
    }
    if (input.mode === "can-bad-input") {
      attempt("bad-input-can", () =>
        continueAsNew<VersioningInput>({
          input: { mode: 123, counterFile: cf, n: 0 } as never,
        }),
      );
      out.value = append(cf, "recovered");
      return out;
    }
    if (input.mode === "hostile") {
      attempt("bad-change-id", () => patched("../escape"));
      attempt("bad-bounds-order", () => getVersion("scoring", 2, 1));
      attempt("bad-bounds-fraction", () => getVersion("scoring", -1, 1.5));
      attempt("bad-attr-key", () => upsertSearchAttributes({ "no spaces": "x" }));
      attempt("bad-attr-value", () =>
        upsertSearchAttributes({ nested: { a: 1 } as never }),
      );
      attempt("empty-upsert", () => upsertSearchAttributes({}));
      attempt("missing-successor", () =>
        continueAsNew<VersioningInput>({
          workflow: "./workflow-versioning-nope.ts",
          input: { mode: "can", counterFile: cf, n: 2 },
        }),
      );
      attempt("direct-garbage-op", () =>
        trap<LifecycleSpec, LifecycleResult>("lifecycle", {
          op: "explode",
        } as never),
      );
      attempt("direct-unknown-field", () =>
        trap<LifecycleSpec, LifecycleResult>("lifecycle", {
          op: "patched",
          changeId: "v2-scoring",
          bogus: 1,
        } as never),
      );
      attempt("direct-missing-bounds", () =>
        trap<LifecycleSpec, LifecycleResult>("lifecycle", {
          op: "getVersion",
          changeId: "scoring",
        }),
      );
      attempt("direct-garbage-attrs", () =>
        trap<LifecycleSpec, LifecycleResult>("lifecycle", {
          op: "upsertSearchAttributes",
          searchAttributes: { team: { nested: true } },
        } as never),
      );
      out.value = append(cf, "hostile-done");
      return out;
    }
    if (input.mode === "kill") {
      const isNew = patched("v2-scoring");
      append(cf, isNew ? "kill-new" : "kill-old");
      upsertSearchAttributes({ phase: "before-kill" });
      appendSlow(cf, "kill-slow");
      append(cf, "kill-after");
      out.value = isNew ? "new-branch" : "old-branch";
      return out;
    }
    if (input.mode === "can-state") {
      if (input.n === 0) {
        setRunState({ plan: "draft", attempts: 1, nested: { tags: ["a", "b"] } });
        append(cf, "state-gen-0");
        append(cf, "state-gen-0-b");
        append(cf, "state-gen-0-c");
        const next = continueAsNew<VersioningInput>({
          input: { mode: "can-state", counterFile: cf, n: 1 },
        });
        out.value = `continued:${next.successorRunId}:${next.generation}`;
        return out;
      }
      const carried = getRunState();
      if (input.n === 1) {
        append(cf, "state-gen-1");
        setRunState({ ...carried, attempts: 2 });
        const next = continueAsNew<VersioningInput>({
          input: { mode: "can-state", counterFile: cf, n: 2 },
        });
        out.value = `gen1:${JSON.stringify(carried)}:${next.successorRunId}`;
        return out;
      }
      out.value = `gen2:${JSON.stringify(carried)}`;
      return out;
    }
    if (input.mode === "can-state-override" || input.mode === "can-state-clear") {
      if (input.n === 0) {
        setRunState({ plan: "original", attempts: 1 });
        const next = continueAsNew<VersioningInput>({
          input: { mode: input.mode, counterFile: cf, n: 1 },
          runState: input.mode === "can-state-clear" ? {} : { plan: "replaced" },
        });
        out.value = `continued:${next.successorRunId}:${next.generation}`;
        return out;
      }
      out.value = `successor-state:${JSON.stringify(getRunState())}`;
      return out;
    }
    if (input.mode === "can-state-hostile") {
      setRunState({ plan: "keep" });
      attempt("garbage-spec-field", () =>
        continueAsNew<VersioningInput>({
          input: { mode: "can", counterFile: cf, n: 2 },
          bogus: 1,
        } as never),
      );
      attempt("garbage-runstate-array", () =>
        continueAsNew<VersioningInput>({
          input: { mode: "can", counterFile: cf, n: 2 },
          runState: ["nope"],
        } as never),
      );
      attempt("garbage-runstate-secret", () =>
        continueAsNew<VersioningInput>({
          input: { mode: "can", counterFile: cf, n: 2 },
          runState: { apiToken: "x" },
        }),
      );
      attempt("direct-garbage-runstate", () =>
        trap<LifecycleSpec, LifecycleResult>("lifecycle", {
          op: "continueAsNew",
          input: { mode: "can", counterFile: cf, n: 2 },
          runState: "nope",
        } as never),
      );
      attempt("direct-unknown-field-can", () =>
        trap<LifecycleSpec, LifecycleResult>("lifecycle", {
          op: "continueAsNew",
          input: { mode: "can", counterFile: cf, n: 2 },
          bogus: 1,
        } as never),
      );
      out.value = append(cf, "can-state-hostile-done");
      return out;
    }
    if (input.mode === "can-kill") {
      if (input.n === 0) {
        setRunState({ plan: "survive-kill", attempts: 7 });
        append(cf, "can-kill-gen-0");
        const next = continueAsNew<VersioningInput>({
          input: { mode: "can-kill", counterFile: cf, n: 1 },
        });
        out.value = `continued:${next.successorRunId}:${next.generation}`;
        return out;
      }
      const carried = getRunState();
      appendSlow(cf, "can-kill-slow");
      append(cf, "can-kill-final");
      out.value = `gen1:${JSON.stringify(carried)}`;
      return out;
    }
    if (input.mode === "mock-can-state") {
      if (input.n === 0) {
        setRunState({ plan: "mock-carried", attempts: 3 });
        const next = continueAsNew<VersioningInput>({
          input: { mode: "mock-can-state", counterFile: cf, n: 1 },
        });
        out.value = `continued:${next.successorRunId}:${next.generation}`;
        return out;
      }
      out.value = `mock-gen1:${JSON.stringify(getRunState())}`;
      return out;
    }
    if (input.mode === "mock-pure") {
      const isNew = patched("v2-scoring");
      const attrs = upsertSearchAttributes({ team: "mock" });
      out.value = `${isNew ? "new" : "old"}:${JSON.stringify(attrs)}`;
      return out;
    }
    out.errorMessage = `unknown mode ${input.mode}`;
    return out;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    out.errorName = rec.name ?? "Error";
    out.errorMessage = rec.message ?? String(e);
    return out;
  }
}
