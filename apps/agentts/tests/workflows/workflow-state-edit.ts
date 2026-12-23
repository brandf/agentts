// State-edit at gate test workflow (next-slices slice 5).
// Modes:
//  - "gate": publish state, suspend at a human gate, re-read
//    state after resume, exec-append the observed plan, and
//    return the observed document — an edit made while held
//    must be what comes back.
//  - "signal": same at a named signal gate.
//  - "kill": publish, gate, re-read, slow exec-append of the
//    observed plan (driver SIGKILLed mid-exec cross-shift),
//    then a done append — exactly once each.
//  - "hostile": secret-named / bad-key / oversize / non-object
//    setRunState and direct-trap garbage — all refused named
//    StateEditRefusal, nothing journaled; then a clean set +
//    get proves the run still works.
//  - "mock-pure": set + get, no gate/exec — mock proves the
//    host-owned lifecycle trap.
//  - "slow": publish, slow exec (edit-while-running refusal),
//    get, return.
//  - "bound-gate" / "bound-signal" / "bound-kill": bindRunState
//    snapshot locals, gate, then read locals WITHOUT any
//    getRunState() re-read — a held edit must already be in
//    the bound object (closure read + property reads), while
//    a plain copy taken before the gate stays the snapshot
//    value (the named residual). bound-kill slow-appends the
//    observed locals plan (driver SIGKILL cross-shift).
//  - "bound-mutation": bind, mutate the bound object locally
//    (publish nothing), gate with no edit — the journal
//    document wins at the resume refresh.
//  - "bound-hostile": secret/bad/non-object bindRunState +
//    direct-trap bind garbage refused named StateEditRefusal,
//    nothing journaled; then a clean bind proves recovery.
declare function trap<I, O>(type: string, arg: unknown): O;
import {
  bindRunState,
  exec,
  gate,
  getRunState,
  setRunState,
} from "../../src/agentts";
import type { LifecycleResult, LifecycleSpec, RunState } from "../../src/agentts";

export interface StateEditInput {
  mode: string;
  counterFile: string;
}

export interface StateEditResult {
  value: string;
  answer: string;
  stateJson: string;
  notes: string[];
}

function append(counterFile: string, label: string, slow = false): string {
  const r = exec({
    cmd: "sh",
    args: [
      "-c",
      slow
        ? 'printf "%s\\n" "$2" >> "$1"; sleep 3; printf "%s" "$2"'
        : 'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"',
      "sh",
      counterFile,
      label,
    ],
  });
  return r.stdout;
}

function publish(): RunState {
  return setRunState({ plan: "draft", attempts: 1, note: "orig" });
}

export default function run(input: StateEditInput): StateEditResult {
  const out: StateEditResult = { value: "", answer: "", stateJson: "", notes: [] };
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
  if (input.mode === "gate" || input.mode === "signal" || input.mode === "kill") {
    publish();
    const g = gate({
      question: "ship this plan?",
      options: ["approve", "reject"],
      ...(input.mode === "signal" ? { signal: "approve-plan" } : {}),
    });
    out.answer = g.answer;
    const state = getRunState();
    out.stateJson = JSON.stringify(state);
    const plan = typeof state.plan === "string" ? state.plan : "missing";
    out.value = append(cf, `observed-${plan}`, input.mode === "kill");
    if (input.mode === "kill") append(cf, "kill-done");
    return out;
  }
  if (
    input.mode === "bound-gate" ||
    input.mode === "bound-signal" ||
    input.mode === "bound-kill" ||
    input.mode === "bound-mutation"
  ) {
    const locals = bindRunState({
      plan: "draft",
      attempts: 1,
      note: "orig",
      cfg: { depth: 1 },
    });
    const plainCopy = locals.plan;
    const readPlan = (): unknown => locals.plan;
    if (input.mode === "bound-mutation") {
      locals.plan = "local-mutation";
      locals.ghost = true;
    }
    const g = gate({
      question: "ship this plan?",
      options: ["approve", "reject"],
      ...(input.mode === "bound-signal" ? { signal: "approve-plan" } : {}),
    });
    out.answer = g.answer;
    // No getRunState() here: the bound locals object itself
    // must already carry any held edit (closure + properties).
    const cfg = locals.cfg as { depth?: unknown } | undefined;
    out.stateJson = JSON.stringify(locals);
    out.value = append(
      cf,
      `locals-${String(readPlan())}-${String(locals.attempts)}-` +
        `${locals.note === undefined ? "deleted" : String(locals.note)}-` +
        `${locals.extra === undefined ? "noextra" : String(locals.extra)}-` +
        `cfg${String(cfg?.depth)}-plain-${String(plainCopy)}` +
        `${locals.ghost === undefined ? "" : "-ghost"}`,
      input.mode === "bound-kill",
    );
    if (input.mode === "bound-kill") append(cf, "kill-done");
    return out;
  }
  if (input.mode === "bound-hostile") {
    attempt("bind-secret", () => bindRunState({ apiToken: "hunter2" }));
    attempt("bind-nested-secret", () =>
      bindRunState({ cfg: { password: "hunter2" } } as never),
    );
    attempt("bind-bad-key", () => bindRunState({ "no spaces": "x" }));
    attempt("bind-non-object", () => bindRunState("nope" as never));
    attempt("direct-bind-secret", () =>
      trap<LifecycleSpec, LifecycleResult>("lifecycle", {
        op: "bindRunState",
        state: { client_secret: "hunter2" },
      } as never),
    );
    attempt("direct-bind-unknown-field", () =>
      trap<LifecycleSpec, LifecycleResult>("lifecycle", {
        op: "bindRunState",
        state: { plan: "x" },
        bogus: 1,
      } as never),
    );
    const before = getRunState();
    out.notes.push(`empty-before:${JSON.stringify(before)}`);
    const locals = bindRunState({ plan: "draft", attempts: 1 });
    out.stateJson = JSON.stringify(locals);
    out.value = append(cf, `bound-clean-${String(locals.plan)}`);
    return out;
  }
  if (input.mode === "slow") {
    publish();
    append(cf, "slow-start", true);
    const state = getRunState();
    out.stateJson = JSON.stringify(state);
    out.value = append(cf, "slow-done");
    return out;
  }
  if (input.mode === "hostile") {
    attempt("secret-key", () => setRunState({ apiToken: "hunter2" }));
    attempt("nested-secret", () =>
      setRunState({ cfg: { password: "hunter2" } } as never),
    );
    attempt("bad-key", () => setRunState({ "no spaces": "x" }));
    attempt("oversize", () => setRunState({ blob: "x".repeat(9000) }));
    attempt("non-object", () => setRunState("nope" as never));
    attempt("direct-garbage-state", () =>
      trap<LifecycleSpec, LifecycleResult>("lifecycle", {
        op: "setRunState",
        state: { client_secret: "hunter2" },
      } as never),
    );
    attempt("direct-unknown-field", () =>
      trap<LifecycleSpec, LifecycleResult>("lifecycle", {
        op: "getRunState",
        bogus: 1,
      } as never),
    );
    attempt("direct-missing-state", () =>
      trap<LifecycleSpec, LifecycleResult>("lifecycle", {
        op: "setRunState",
      } as never),
    );
    const before = getRunState();
    out.notes.push(`empty-before:${JSON.stringify(before)}`);
    publish();
    const after = getRunState();
    out.stateJson = JSON.stringify(after);
    out.value = append(cf, "hostile-done");
    return out;
  }
  if (input.mode === "mock-pure") {
    const set = publish();
    const got = getRunState();
    out.stateJson = JSON.stringify(got);
    out.value = `${set.plan}/${got.plan}/${got.attempts}`;
    return out;
  }
  out.value = `unknown mode ${input.mode}`;
  return out;
}
