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
declare function trap<I, O>(type: string, arg: unknown): O;
import {
  continueAsNew,
  deprecatePatch,
  exec,
  getVersion,
  patched,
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
