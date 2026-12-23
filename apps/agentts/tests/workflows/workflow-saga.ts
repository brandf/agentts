// Saga compensation hooks test workflow (backlog slice 17).
// Modes (counter file records every do/undo exec in order):
//  - "success": steps a,b + hook, all succeed — no undo runs.
//  - "fail": a,b, hook notify, then c throws — rollback is
//    exactly notify,b,a (reverse registration); c's own
//    compensation never registered (c did not succeed).
//  - "comp-fail": b's compensation throws — a still
//    compensates, SagaError names original + b.
//  - "on-failure": b compensateOnFailure — b throws after a
//    partial effect, its hook runs with undefined, then a.
//  - "nested": inner saga i1,i2 throws — inner rolls back
//    i2,i1, then outer rolls back o1.
//  - "hostile": duplicate/bad names, non-function hooks,
//    garbage compensateOnFailure, register-after-close,
//    direct-trap garbage markers — all refused named,
//    refused steps never run.
//  - "kill": a,b succeed, c throws; undo-b completes, undo-a
//    is slow — driver SIGKILLed mid-undo-a cross-shift.
//  - "mock-pure": no exec traps; pure steps + failure, so
//    the mock adapter proves the host-owned markers.
//  - "gate-cancel": step a, then hold at a gate inside the
//    saga — a delivered CancellationError (request-cancel
//    child) rolls back a, then rethrows (run cancelled).
declare function trap<I, O>(type: string, arg: unknown): O;
import { exec, gate, saga } from "../../src/agentts";
import type { SagaContext, SagaMarkerResult, SagaMarkerSpec } from "../../src/agentts";

export interface SagaInput {
  mode: string;
  counterFile: string;
}

export interface SagaFailure {
  name: string;
  errorName: string;
  errorMessage: string;
}

export interface SagaResult {
  value: string;
  errorName: string;
  errorMessage: string;
  failures: SagaFailure[];
  notes: string[];
}

function blank(): SagaResult {
  return { value: "", errorName: "", errorMessage: "", failures: [], notes: [] };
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

export default function run(input: SagaInput): SagaResult {
  const out = blank();
  const cf = input.counterFile;
  try {
    if (input.mode === "success") {
      out.value = saga("checkout", (s) => {
        const a = s.step({
          name: "a",
          do: () => append(cf, "do-a"),
          compensate: () => append(cf, "undo-a"),
        });
        s.onCompensate("notify", () => append(cf, "undo-notify"));
        const b = s.step({
          name: "b",
          do: () => append(cf, "do-b"),
          compensate: () => append(cf, "undo-b"),
        });
        return `${a}+${b}`;
      });
      return out;
    }
    if (input.mode === "fail" || input.mode === "comp-fail" || input.mode === "kill") {
      out.value = saga("checkout", (s) => {
        s.step({
          name: "a",
          do: () => append(cf, "do-a"),
          compensate: () =>
            input.mode === "kill" ? appendSlow(cf, "undo-a") : append(cf, "undo-a"),
        });
        s.step({
          name: "b",
          do: () => append(cf, "do-b"),
          compensate: () => {
            append(cf, "undo-b");
            if (input.mode === "comp-fail") throw new Error("undo-b broke");
          },
        });
        if (input.mode === "fail") {
          s.onCompensate("notify", () => append(cf, "undo-notify"));
        }
        s.step({
          name: "c",
          do: () => {
            append(cf, "do-c");
            throw new Error("step c exploded");
          },
          compensate: () => append(cf, "undo-c"),
        });
        return "unreachable";
      });
      return out;
    }
    if (input.mode === "on-failure") {
      out.value = saga("partial", (s) => {
        s.step({
          name: "a",
          do: () => append(cf, "do-a"),
          compensate: () => append(cf, "undo-a"),
        });
        s.step({
          name: "b",
          compensateOnFailure: true,
          do: (): string => {
            append(cf, "do-b-partial");
            throw new Error("b half-applied");
          },
          compensate: (r) => append(cf, `undo-b-${r === undefined ? "undefined" : r}`),
        });
        return "unreachable";
      });
      return out;
    }
    if (input.mode === "nested") {
      out.value = saga("outer", (s) => {
        s.step({
          name: "o1",
          do: () => append(cf, "do-o1"),
          compensate: () => append(cf, "undo-o1"),
        });
        return saga("inner", (t) => {
          t.step({
            name: "i1",
            do: () => append(cf, "do-i1"),
            compensate: () => append(cf, "undo-i1"),
          });
          t.step({
            name: "i2",
            do: () => append(cf, "do-i2"),
            compensate: () => append(cf, "undo-i2"),
          });
          throw new Error("inner exploded");
        });
      });
      return out;
    }
    if (input.mode === "mock-pure") {
      out.value = saga("pure", (s) => {
        s.step({ name: "a", do: () => "A", compensate: () => {} });
        s.step({ name: "b", do: () => "B", compensate: () => {} });
        throw new Error("pure failure");
      });
      return out;
    }
    if (input.mode === "gate-cancel") {
      // No try/catch around the saga: the delivered
      // CancellationError rolls back a, then rethrows so
      // the run ends cancelled (not done, not failed).
      out.value = saga("gated", (s) => {
        s.step({
          name: "a",
          do: () => append(cf, "do-a"),
          compensate: () => append(cf, "undo-a"),
        });
        gate({ question: "proceed?" });
        return append(cf, "do-b");
      });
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
      attempt("bad-saga-name", () => saga("../escape", () => "x"));
      attempt("bad-body", () => saga("ok", null as never));
      let captured: SagaContext | null = null;
      saga("hostile", (s) => {
        captured = s;
        s.step({ name: "a", do: () => append(cf, "do-a"), compensate: () => append(cf, "undo-a") });
        attempt("duplicate", () =>
          s.step({ name: "a", do: () => append(cf, "do-a-again"), compensate: () => {} }),
        );
        attempt("bad-step-name", () =>
          s.step({ name: "no spaces", do: () => append(cf, "do-bad"), compensate: () => {} }),
        );
        attempt("bad-compensate", () =>
          s.step({ name: "b", do: () => append(cf, "do-b"), compensate: "undo" as never }),
        );
        attempt("bad-onfailure", () =>
          s.step({
            name: "c",
            do: () => append(cf, "do-c"),
            compensate: () => {},
            compensateOnFailure: "yes" as never,
          }),
        );
        attempt("onfailure-no-hook", () =>
          s.step({ name: "d", do: () => append(cf, "do-d"), compensateOnFailure: true } as never),
        );
        attempt("bad-hook", () => s.onCompensate("notify", null as never));
        attempt("duplicate-hook", () => s.onCompensate("a", () => {}));
        return "done";
      });
      attempt("after-close-hook", () => captured!.onCompensate("late", () => append(cf, "undo-late")));
      attempt("after-close-step", () =>
        captured!.step({ name: "late", do: () => append(cf, "do-late"), compensate: () => {} }),
      );
      attempt("direct-garbage-op", () =>
        trap<SagaMarkerSpec, SagaMarkerResult>("saga", { op: "explode", saga: "hostile" }),
      );
      attempt("direct-unknown-field", () =>
        trap<SagaMarkerSpec, SagaMarkerResult>("saga", {
          op: "begin",
          saga: "hostile",
          bogus: 1,
        } as never),
      );
      attempt("direct-step-on-begin", () =>
        trap<SagaMarkerSpec, SagaMarkerResult>("saga", { op: "begin", saga: "hostile", step: "a" }),
      );
      out.value = "hostile-done";
      return out;
    }
    out.errorMessage = `unknown mode ${input.mode}`;
    return out;
  } catch (e) {
    if (input.mode === "gate-cancel") throw e;
    const rec = e as {
      name?: string;
      message?: string;
      failures?: SagaFailure[];
    };
    out.errorName = rec.name ?? "Error";
    out.errorMessage = rec.message ?? String(e);
    out.failures = rec.failures ?? [];
    return out;
  }
}
