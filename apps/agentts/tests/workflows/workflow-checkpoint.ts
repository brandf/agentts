// Checkpoint trap test workflow (PM 2026-12-23d slice 4).
// Modes: basic (save + restore exact + fork + restore
// fork), restore (cross-run restore by name), hostile
// (battery of refused specs caught by name around one
// clean checkpoint), direct-hostile (direct trap()
// garbage caught), kill (save, slow exec — SIGKILL
// cross-shift: restore exact after restart, saved once),
// mock (save + restore in one run).
import {
  checkpoint,
  exec,
  type CheckpointResult,
  type CheckpointSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CheckpointInput {
  mode: string;
  label: string;
}
export interface CheckpointOut {
  value: string;
  lines: string[];
}

const STATE = {
  step: 3,
  plan: ["research", "build"],
  flags: { done: true, retries: 2 },
  note: "exact-state-marker",
};

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { name?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.name ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: CheckpointResult): string {
  return `${r.op}:${r.name}:state=${JSON.stringify(r.state)}:from=${r.savedByRunId}:forkedFrom=${r.forkedFrom}`;
}

export default function run(input: CheckpointInput): CheckpointOut {
  const lines: string[] = [];
  if (input.mode === "basic") {
    const saved = checkpoint({ op: "save", name: "basic-ckpt", state: STATE });
    const restored = checkpoint({ op: "restore", name: "basic-ckpt" });
    const forked = checkpoint({ op: "fork", name: "basic-ckpt", as: "basic-fork" });
    const forkRestored = checkpoint({ op: "restore", name: "basic-fork" });
    lines.push(`saved ${describe(saved)}`);
    return {
      value: `basic:${describe(restored)}|${describe(forked)}|${describe(forkRestored)}`,
      lines,
    };
  }
  if (input.mode === "restore") {
    const r = checkpoint({ op: "restore", name: "basic-ckpt" });
    return { value: `restore:${describe(r)}`, lines };
  }
  if (input.mode === "mock") {
    checkpoint({ op: "save", name: "mock-ckpt", state: STATE });
    const r = checkpoint({ op: "restore", name: "mock-ckpt" });
    return { value: `mock:${describe(r)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("bad-op", () =>
      checkpoint({ op: "delete", name: "x" } as unknown as CheckpointSpec)));
    lines.push(attempt("bad-name", () =>
      checkpoint({ op: "save", name: "bad name!", state: {} })));
    lines.push(attempt("secret-name", () =>
      checkpoint({ op: "save", name: "apiKey", state: {} })));
    lines.push(attempt("no-state", () =>
      checkpoint({ op: "save", name: "nostate" })));
    lines.push(attempt("secret-in-state", () =>
      checkpoint({ op: "save", name: "secretstate", state: { nested: { apiToken: "x" } } })));
    lines.push(attempt("save-with-as", () =>
      checkpoint({ op: "save", name: "withas", state: {}, as: "other" })));
    lines.push(attempt("restore-unknown", () =>
      checkpoint({ op: "restore", name: "ghost" })));
    lines.push(attempt("restore-with-state", () =>
      checkpoint({ op: "restore", name: "ghost", state: {} })));
    lines.push(attempt("secret-field", () =>
      checkpoint({ op: "save", name: "sf", state: {}, password: "y" } as unknown as CheckpointSpec)));
    lines.push(attempt("unknown-field", () =>
      checkpoint({ op: "save", name: "uf", state: {}, ttl: 5 } as unknown as CheckpointSpec)));
    checkpoint({ op: "save", name: "hostile-ckpt", state: STATE });
    lines.push(attempt("duplicate-name", () =>
      checkpoint({ op: "save", name: "hostile-ckpt", state: { other: true } })));
    lines.push(attempt("fork-unknown", () =>
      checkpoint({ op: "fork", name: "ghost", as: "ghost-fork" })));
    lines.push(attempt("fork-duplicate", () =>
      checkpoint({ op: "fork", name: "hostile-ckpt", as: "hostile-ckpt" })));
    const r = checkpoint({ op: "restore", name: "hostile-ckpt" });
    lines.push(`clean ${describe(r)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<CheckpointSpec, CheckpointResult>("checkpoint", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CheckpointSpec, CheckpointResult>("checkpoint", {
        op: "save", name: "d1", state: {}, apiToken: "y",
      })));
    lines.push(attempt("direct-bad-op", () =>
      trap<CheckpointSpec, CheckpointResult>("checkpoint", { op: "delete", name: "d2" })));
    const saved = checkpoint({ op: "save", name: "direct-ckpt", state: STATE });
    lines.push(`clean ${describe(saved)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    checkpoint({ op: "save", name: "kill-ckpt", state: STATE });
    const slow = exec({ cmd: "sh", args: ["-c", "sleep 8; printf slow-done"] });
    const r = checkpoint({ op: "restore", name: "kill-ckpt" });
    return { value: `kill:${slow.stdout}:${describe(r)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
