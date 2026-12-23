// Cross-thread store test workflow (next-slices slice 6).
// Modes:
//  - "put": storePut two tagged memories, return revisions —
//    a later run ("read") must find them across processes.
//  - "read": storeGet + storeSearch (text) + storeList
//    (prefix) + storeGet of a missing key (null) — proves
//    the second run reads the first run's puts.
//  - "delete": storeDelete one key, storeGet proves it gone.
//  - "hostile": bad/secret keys, nested secret, oversize,
//    bad tag, filterless search, missing delete, and
//    direct-trap garbage — all refused named StoreRefusal,
//    nothing written; then a clean put+get proves recovery.
//  - "kill": storePut, slow exec-append (driver SIGKILLed
//    mid-exec cross-shift), done append — the entry survives
//    the kill and the restart finishes exactly once with
//    revision still 1 (put not duplicated).
//  - "mock-pure": put + get + search, no exec — mock proves
//    the host-owned lifecycle trap.
declare function trap<I, O>(type: string, arg: unknown): O;
import {
  exec,
  storeDelete,
  storeGet,
  storeList,
  storePut,
  storeSearch,
} from "../../src/agentts";
import type { LifecycleResult, LifecycleSpec } from "../../src/agentts";

export interface MemoryStoreInput {
  mode: string;
  counterFile: string;
}

export interface MemoryStoreResult {
  value: string;
  json: string;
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

export default function run(input: MemoryStoreInput): MemoryStoreResult {
  const out: MemoryStoreResult = { value: "", json: "", notes: [] };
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

  if (input.mode === "put") {
    const a = storePut({
      key: "thread/42/summary",
      value: { text: "Brandon prefers jatoba for boxes", turns: 12 },
      tags: ["wood", "prefs"],
    });
    const b = storePut({
      key: "prefs/wood",
      value: "jatoba",
      tags: ["wood"],
    });
    out.value = `put:${a.key}@${a.revision}:${b.key}@${b.revision}`;
    out.json = JSON.stringify({ a, b });
    append(cf, "put-done");
    return out;
  }

  if (input.mode === "read") {
    const got = storeGet("thread/42/summary");
    const missing = storeGet("thread/99/summary");
    const found = storeSearch({ query: "jatoba boxes" });
    const byTag = storeSearch({ tag: "wood" });
    const listed = storeList({ prefix: "thread/" });
    out.value = got ? `read:${(got.value as { text: string }).text}` : "read:missing";
    out.json = JSON.stringify({
      got,
      missing,
      foundKeys: found.entries.map((e) => e.key),
      foundTotal: found.total,
      byTagKeys: byTag.entries.map((e) => e.key),
      listedKeys: listed.entries.map((e) => e.key),
    });
    append(cf, "read-done");
    return out;
  }

  if (input.mode === "delete") {
    const deleted = storeDelete("prefs/wood");
    const after = storeGet("prefs/wood");
    out.value = `deleted:${deleted.key}@${deleted.revision}:after=${after === null ? "null" : "present"}`;
    return out;
  }

  if (input.mode === "kill") {
    const entry = storePut({
      key: "kill/fact",
      value: { text: "survives the kill" },
      tags: ["kill"],
    });
    append(cf, `kill-put-rev${entry.revision}`, true);
    const got = storeGet("kill/fact");
    out.value = `kill:${got?.revision}:${(got?.value as { text: string })?.text}`;
    append(cf, "kill-done");
    return out;
  }

  if (input.mode === "mock-pure") {
    const put = storePut({
      key: "mock/fact",
      value: { text: "mock memory" },
      tags: ["mock"],
    });
    const got = storeGet("mock/fact");
    const found = storeSearch({ query: "mock memory" });
    out.value = `mock:${put.revision}:${(got?.value as { text: string })?.text}:${found.total}`;
    return out;
  }

  if (input.mode === "hostile") {
    attempt("bad-key", () => storePut({ key: "no spaces!", value: 1 }));
    attempt("traversal-key", () => storePut({ key: "../escape", value: 1 }));
    attempt("secret-key", () => storePut({ key: "auth/apiToken", value: "hunter2" }));
    attempt("nested-secret", () =>
      storePut({ key: "cfg/one", value: { nested: { password: "hunter2" } } }),
    );
    attempt("proto-key", () =>
      storePut({ key: "cfg/two", value: JSON.parse('{"__proto__":{"polluted":true}}') }),
    );
    attempt("oversize", () =>
      storePut({ key: "cfg/big", value: "x".repeat(70_000) }),
    );
    attempt("bad-tag", () => storePut({ key: "cfg/three", value: 1, tags: ["no spaces"] }));
    attempt("filterless-search", () => storeSearch({}));
    attempt("bad-limit", () => storeSearch({ query: "x", limit: 0 }));
    attempt("delete-missing", () => storeDelete("cfg/ghost"));
    attempt("get-bad-key", () => storeGet("no spaces!"));
    // Direct-trap garbage: the host must refuse, not just the helper.
    attempt("direct-unknown-field", () =>
      trap<LifecycleSpec, LifecycleResult>("lifecycle", {
        op: "storePut",
        key: "cfg/direct",
        value: 1,
        bogus: true,
      }),
    );
    attempt("direct-missing-value", () =>
      trap<LifecycleSpec, LifecycleResult>("lifecycle", {
        op: "storePut",
        key: "cfg/direct",
      }),
    );
    attempt("direct-nested-secret", () =>
      trap<LifecycleSpec, LifecycleResult>("lifecycle", {
        op: "storePut",
        key: "cfg/direct",
        value: { client_secret: "hunter2" },
      }),
    );
    attempt("direct-bad-op", () =>
      trap<LifecycleSpec, LifecycleResult>("lifecycle", { op: "storeWipe" }),
    );
    const clean = storePut({ key: "cfg/clean", value: { ok: true }, tags: ["cfg"] });
    const got = storeGet("cfg/clean");
    out.value = `hostile-done:${clean.revision}:${(got?.value as { ok: boolean })?.ok}`;
    return out;
  }

  out.value = `unknown-mode:${input.mode}`;
  return out;
}
