#!/usr/bin/env bun
/**
 * Cross-thread store (next-slices slice 6).
 *
 * Queryable long-term memory across runs: storePut/storeGet/
 * storeDelete/storeList/storeSearch in workflows (one
 * host-owned lifecycle trap, every adapter) and `agentts
 * store put|get|delete|list|search` on the CLI, over
 * <stateDir>/store/<namespace>.json. Latest put wins with a
 * monotonic revision + provenance (which run, when); text
 * terms / tag / key-prefix search; namespace-scoped (another
 * namespace's key reads exactly like a missing key).
 *
 *   A. CLI happy: put/get/search (terms/tag/prefix)/list,
 *      revision bump on re-put, delete, missing get/delete
 *      refused named.
 *   B. Cross-run: run 1 puts, CLI reads it with provenance,
 *      run 2 (fresh process) gets/searches/lists it, query +
 *      timeline name the puts (keys only), run 3 deletes.
 *   C. Namespace: same key coexists per namespace, cross
 *      get/search/list see nothing, workflow read at home
 *      sees home's value, namespace-remove counts entries.
 *   D. Hostile CLI: bad/traversal/secret keys, nested
 *      secret, oversize, bad JSON/tag/flags/limit, filterless
 *      search — refused named, nothing written, no secret in
 *      the store file; a valid put still lands after.
 *   E. Hostile workflow + direct-trap garbage refused named
 *      StoreRefusal by helper and host alike; clean recovery.
 *   F. Corrupt store fails closed named on every verb (not
 *      JSON, and hash-tampered), file never reset/overwritten.
 *   G. Concurrency: parallel CLI puts (distinct keys lose
 *      nothing; same key serializes to revision N).
 *   H. Cross-shift kill: driver SIGKILLed mid-exec after a
 *      put, entry survives, restart finishes exactly once,
 *      revision still 1 (put not duplicated).
 *   I. Mock: put/get/search host-owned under the mock adapter.
 *
 * Every leg drives through fresh CLI processes over a state
 * dir, so cross-shift is by construction, not a special case.
 *
 *   MEMORY_STORE_WORKDIR=<dir> bun tests/test-memory-store.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-memory-store.ts");
const WORKDIR =
  process.env.MEMORY_STORE_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "memory-store-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const FAILURES: string[] = [];
let checks = 0;
function check(cond: boolean, msg: string): void {
  checks++;
  if (cond) console.log(msg);
  else {
    console.log(`FAIL: ${msg}`);
    FAILURES.push(msg);
  }
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function cliAsync(args: string[], detached = false) {
  const p = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
    detached,
  });
  let out = "";
  let err = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (err += d));
  const done = new Promise<{ rc: number; out: string; err: string }>((resolve) => {
    p.on("close", (rc) => resolve({ rc: rc ?? 1, out, err }));
  });
  return { done, pid: p.pid ?? -1 };
}
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function counter(sd: string): string[] {
  const p = path.join(sd, "counter.txt");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
}
function store(sd: string, args: string[], namespace?: string) {
  const r = cli(["store", ...args, ...(namespace ? ["--namespace", namespace] : []), "--state-dir", sd]);
  let parsed: any = null;
  try { parsed = JSON.parse(r.out); } catch { /* refusal or text list */ }
  return { ...r, parsed };
}
function submit(
  sd: string,
  runId: string,
  mode: string,
  opts: { adapter?: string; namespace?: string } = {},
): { rc: number; out: string; err: string } {
  return cli([
    "run", WORKFLOW, "--run-id", runId,
    "--adapter", opts.adapter ?? "direct",
    "--gates", "hold",
    "--input", JSON.stringify({ mode, counterFile: path.join(sd, "counter.txt") }),
    ...(opts.namespace ? ["--namespace", opts.namespace] : []),
    "--state-dir", sd,
  ]);
}
function drive(sd: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli([
    "queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    ...(opts.namespace ? ["--namespace", opts.namespace] : []),
    "--state-dir", sd,
  ]);
}
function result(sd: string, runId: string, namespace?: string): any {
  const r = cli(["result", runId, ...(namespace ? ["--namespace", namespace] : []), "--state-dir", sd]);
  try { return JSON.parse(r.out); } catch { return { __raw: r.out, __err: r.err, __rc: r.rc }; }
}
function queueStatus(sd: string, runId: string): string | undefined {
  const q = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  const entries = (Array.isArray(q) ? q : q.entries).filter((e: any) => e.runId === runId);
  return entries[entries.length - 1]?.status;
}
function journalEvents(sd: string, runId: string): any[] {
  const p = path.join(sd, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return true;
    await sleep(50);
  }
  check(false, `timeout waiting for: ${what}`);
  return false;
}

// ---------------------------------------------------------------- A
{
  const sd = stateDirFor("cli");
  const put1 = store(sd, ["put", "thread/42/summary", '{"text":"Brandon prefers jatoba for boxes","turns":12}', "--tag", "wood", "--tag", "prefs"]);
  check(put1.rc === 0 && put1.parsed?.revision === 1 && put1.parsed?.putByRunId === null &&
      put1.parsed?.namespace === "default" && put1.parsed?.tags?.join(",") === "prefs,wood" &&
      typeof put1.parsed?.hash === "string" && put1.parsed?.createdAt === put1.parsed?.updatedAt,
    `A OK: CLI put rev1 with sorted tags + provenance (${put1.rc})`);
  store(sd, ["put", "prefs/wood", '"jatoba"', "--tag", "wood"]);
  store(sd, ["put", "thread/43/summary", '{"text":"walnut shelf plan"}', "--tag", "shelf"]);
  const got = store(sd, ["get", "thread/42/summary"]);
  check(got.rc === 0 && got.parsed?.value?.text?.includes("jatoba") && got.parsed?.value?.turns === 12,
    `A OK: CLI get returns the value + provenance`);
  const byText = store(sd, ["search", "jatoba", "boxes", "--json"]);
  check(byText.parsed?.total === 1 && byText.parsed?.entries?.[0]?.key === "thread/42/summary",
    `A OK: text search ANDs terms over value (${JSON.stringify(byText.parsed?.entries?.map((e: any) => e.key))})`);
  const byTag = store(sd, ["search", "--tag", "wood", "--json"]);
  check(byTag.parsed?.total === 2, `A OK: tag search finds both wood entries (total ${byTag.parsed?.total})`);
  const byPrefix = store(sd, ["list", "--prefix", "thread/", "--json"]);
  check(byPrefix.parsed?.total === 2 && byPrefix.parsed?.entries?.[0]?.key === "thread/42/summary",
    `A OK: list prefix filter, key-sorted`);
  const limited = store(sd, ["list", "--limit", "2", "--json"]);
  check(limited.parsed?.entries?.length === 2 && limited.parsed?.total === 3,
    `A OK: list limit caps entries, total counts all (total ${limited.parsed?.total})`);
  const reput = store(sd, ["put", "prefs/wood", '"wenge"', "--tag", "wood"]);
  check(reput.parsed?.revision === 2 && reput.parsed?.value === "wenge" &&
      reput.parsed?.createdAt <= reput.parsed?.updatedAt,
    `A OK: re-put replaces value, revision bumps to 2`);
  const del = store(sd, ["delete", "prefs/wood"]);
  check(del.rc === 0 && del.parsed?.key === "prefs/wood" && del.parsed?.revision === 2,
    `A OK: delete returns the deleted entry`);
  const gone = store(sd, ["get", "prefs/wood"]);
  const delAgain = store(sd, ["delete", "prefs/wood"]);
  check(gone.rc === 1 && gone.err.includes('no entry "prefs/wood"') &&
      delAgain.rc === 1 && delAgain.err.includes("nothing deleted"),
    `A OK: missing get/delete refused named (rc ${gone.rc}/${delAgain.rc})`);
  const emptySearch = store(sd, ["search", "unobtainium", "--json"]);
  check(emptySearch.rc === 0 && emptySearch.parsed?.total === 0,
    `A OK: search with no match is empty, not an error`);
}

// ---------------------------------------------------------------- B
{
  const sd = stateDirFor("cross-run");
  check(submit(sd, "put1", "put").rc === 0, `B OK: put run submitted`);
  check(drive(sd).rc === 0 && queueStatus(sd, "put1") === "done", `B OK: put run done`);
  const r1 = result(sd, "put1");
  check(r1.value === "put:thread/42/summary@1:prefs/wood@1",
    `B OK: workflow storePut both entries (${r1.value})`);
  const cliGot = store(sd, ["get", "thread/42/summary"]);
  check(cliGot.parsed?.putByRunId === "put1" && cliGot.parsed?.value?.turns === 12,
    `B OK: CLI reads run 1's put with run provenance (${cliGot.parsed?.putByRunId})`);
  const q = JSON.parse(cli(["query", "put1", "--state-dir", sd]).out);
  check(q.store?.length === 2 && q.store[0].op === "put" &&
      q.store[0].key === "thread/42/summary" && q.store[0].revision === 1 &&
      !JSON.stringify(q.store).includes("jatoba"),
    `B OK: query lists store puts keys-only (${JSON.stringify(q.store)})`);
  const tl = cli(["timeline", "put1", "--state-dir", sd]);
  check(tl.rc === 0 && tl.out.includes("remembered") && tl.out.includes("thread/42/summary") &&
      !tl.out.includes("prefers jatoba"),
    `B OK: timeline names the remembered key, never the value`);
  check(journalEvents(sd, "put1").filter((e) => e.event === "store-put").length === 2,
    `B OK: both puts journaled store-put`);
  // Second run, fresh process: reads the first run's memory.
  submit(sd, "read1", "read");
  drive(sd);
  const r2 = result(sd, "read1");
  const readJson = JSON.parse(r2.json ?? "{}");
  check(queueStatus(sd, "read1") === "done" &&
      r2.value === "read:Brandon prefers jatoba for boxes" &&
      readJson.missing === null &&
      JSON.stringify(readJson.foundKeys) === JSON.stringify(["thread/42/summary"]) &&
      JSON.stringify(readJson.byTagKeys) === JSON.stringify(["prefs/wood", "thread/42/summary"]) &&
      JSON.stringify(readJson.listedKeys) === JSON.stringify(["thread/42/summary"]),
    `B OK: second run gets/searches/lists first run's puts, missing is null (${r2.value} ${r2.json})`);
  submit(sd, "del1", "delete");
  drive(sd);
  const r3 = result(sd, "del1");
  check(r3.value === "deleted:prefs/wood@1:after=null" &&
      store(sd, ["get", "prefs/wood"]).rc === 1,
    `B OK: third run deletes, CLI confirms gone (${r3.value})`);
}

// ---------------------------------------------------------------- C
{
  const sd = stateDirFor("namespace");
  check(cli(["namespace", "add", "proj-a", "--state-dir", sd]).rc === 0,
    `C OK: namespace proj-a added`);
  store(sd, ["put", "shared/key", '"default-value"', "--tag", "shared"]);
  store(sd, ["put", "shared/key", '"proj-a-value"', "--tag", "shared"], "proj-a");
  const homeGot = store(sd, ["get", "shared/key"], "proj-a");
  const defaultGot = store(sd, ["get", "shared/key"]);
  check(homeGot.parsed?.value === "proj-a-value" && homeGot.parsed?.namespace === "proj-a" &&
      defaultGot.parsed?.value === "default-value",
    `C OK: same key coexists per namespace with distinct values`);
  store(sd, ["put", "only/default", '"secret-ish-note"']);
  const crossGet = store(sd, ["get", "only/default"], "proj-a");
  const crossSearch = store(sd, ["search", "secret-ish-note", "--json"], "proj-a");
  const crossList = store(sd, ["list", "--json"], "proj-a");
  check(crossGet.rc === 1 && crossGet.err.includes('no entry "only/default"') &&
      crossSearch.parsed?.total === 0 &&
      crossList.parsed?.entries?.every((e: any) => e.key !== "only/default"),
    `C OK: cross-namespace get/search/list see nothing (get reads like missing)`);
  const crossDelete = store(sd, ["delete", "only/default"], "proj-a");
  check(crossDelete.rc === 1 && store(sd, ["get", "only/default"]).rc === 0,
    `C OK: cross-namespace delete refused, home entry untouched`);
  // Workflow read at home sees home's entries only.
  store(sd, ["put", "thread/42/summary", '{"text":"proj-a jatoba boxes"}'], "proj-a");
  store(sd, ["put", "prefs/wood", '"proj-a-wood"', "--tag", "wood"], "proj-a");
  submit(sd, "nsread", "read", { namespace: "proj-a" });
  drive(sd, { namespace: "proj-a" });
  const r = result(sd, "nsread", "proj-a");
  check(r.value === "read:proj-a jatoba boxes",
    `C OK: workflow in proj-a reads proj-a memory (${r.value})`);
  // Namespace-remove accounting.
  cli(["namespace", "add", "proj-b", "--state-dir", sd]);
  store(sd, ["put", "held/entry", "1"], "proj-b");
  const removeHeld = cli(["namespace", "remove", "proj-b", "--state-dir", sd]);
  check(removeHeld.rc === 1 && removeHeld.err.includes("1 store entry"),
    `C OK: namespace-remove refused naming store entries (${removeHeld.err.trim().slice(0, 140)})`);
  store(sd, ["delete", "held/entry"], "proj-b");
  check(cli(["namespace", "remove", "proj-b", "--state-dir", sd]).rc === 0,
    `C OK: namespace removes once its store is empty`);
}

// ---------------------------------------------------------------- D
{
  const sd = stateDirFor("hostile-cli");
  store(sd, ["put", "keep/me", '"original"']);
  const cases: [string, string[], RegExp][] = [
    ["bad-key", ["put", "no spaces!", "1"], /is invalid/],
    ["traversal-key", ["put", "../escape", "1"], /is invalid/],
    ["secret-key", ["put", "auth/apiToken", '"hunter2"'], /names a secret/],
    ["nested-secret", ["put", "cfg/one", '{"nested":{"password":"hunter2"}}'], /names a secret/],
    ["proto-key", ["put", "cfg/two", '{"__proto__":{"polluted":true}}'], /prototype key/],
    ["oversize", ["put", "cfg/big", JSON.stringify("x".repeat(70_000))], /over the 65536-byte cap/],
    ["bad-json", ["put", "cfg/three", "{nope"], /not valid JSON/],
    ["bad-tag", ["put", "cfg/four", "1", "--tag", "no spaces"], /tag .* is invalid/],
    ["unknown-flag", ["put", "cfg/five", "1", "--bogus"], /unknown flag/],
    ["unknown-subcommand", ["wipe"], /unknown subcommand/],
    ["filterless-search", ["search"], /search needs a query/],
    ["bad-limit", ["list", "--limit", "0"], /--limit needs an integer/],
    ["garbage-limit", ["list", "--limit", "many"], /--limit needs an integer/],
    ["dup-limit", ["list", "--limit", "1", "--limit", "2"], /--limit given 2 times/],
    ["extra-positional", ["get", "keep/me", "extra"], /get needs exactly one key/],
    ["missing-value", ["put", "cfg/six"], /put needs a key and a value-json/],
    ["list-query", ["list", "jatoba"], /list takes no query/],
  ];
  for (const [label, args, pattern] of cases) {
    const r = store(sd, args);
    check(r.rc === 1 && pattern.test(r.err),
      `D HOSTILE OK: ${label} refused named (rc ${r.rc} ${r.err.trim().slice(0, 110)})`);
  }
  const listed = store(sd, ["list", "--json"]);
  const storeFile = fs.readFileSync(path.join(sd, "store", "default.json"), "utf8");
  check(listed.parsed?.total === 1 && listed.parsed?.entries?.[0]?.value === "original" &&
      !storeFile.includes("hunter2"),
    `D OK: nothing hostile written — one original entry, no secret in the store file`);
  const ok = store(sd, ["put", "cfg/after", '"fine"']);
  check(ok.rc === 0 && ok.parsed?.revision === 1,
    `D OK: a valid put still lands after the refusals`);
}

// ---------------------------------------------------------------- E
{
  const sd = stateDirFor("hostile-workflow");
  submit(sd, "hw1", "hostile");
  drive(sd);
  const r = result(sd, "hw1");
  const notes: string[] = r.notes ?? [];
  const noteFor = (label: string) => notes.find((n) => n.startsWith(`${label}:`)) ?? "";
  check(/StoreRefusal:.*is invalid/.test(noteFor("bad-key")) &&
      /StoreRefusal:.*is invalid/.test(noteFor("traversal-key")) &&
      /StoreRefusal:.*names a secret/.test(noteFor("secret-key")) &&
      /StoreRefusal:.*names a secret/.test(noteFor("nested-secret")) &&
      /StoreRefusal:.*prototype key/.test(noteFor("proto-key")),
    `E OK: bad/traversal/secret/nested-secret/proto puts refused named in-workflow`);
  check(/StoreRefusal:.*over the 65536-byte cap/.test(noteFor("oversize")) &&
      /StoreRefusal:.*tags must be/.test(noteFor("bad-tag")) &&
      /StoreRefusal:.*needs a query/.test(noteFor("filterless-search")) &&
      /StoreRefusal:.*limit must be/.test(noteFor("bad-limit")) &&
      /StoreRefusal:.*nothing deleted/.test(noteFor("delete-missing")) &&
      /StoreRefusal:.*is invalid/.test(noteFor("get-bad-key")),
    `E OK: oversize/bad-tag/filterless/bad-limit/delete-missing/get-bad-key refused named`);
  check(/StoreRefusal:.*unknown field/.test(noteFor("direct-unknown-field")) &&
      /StoreRefusal:.*carries no value/.test(noteFor("direct-missing-value")) &&
      /StoreRefusal:.*names a secret/.test(noteFor("direct-nested-secret")) &&
      /VersionRefusal:.*op must be one of/.test(noteFor("direct-bad-op")),
    `E OK: direct-trap garbage refused named by the host, not just the helper`);
  const listed = store(sd, ["list", "--json"]);
  const storeFile = fs.readFileSync(path.join(sd, "store", "default.json"), "utf8");
  check(r.value === "hostile-done:1:true" && listed.parsed?.total === 1 &&
      listed.parsed?.entries?.[0]?.key === "cfg/clean" && !storeFile.includes("hunter2"),
    `E OK: only the clean put landed, no secret in the store file (${r.value})`);
  check(journalEvents(sd, "hw1").filter((e) => e.event === "store-put").length === 1,
    `E OK: exactly one store-put journaled (the clean one)`);
}

// ---------------------------------------------------------------- F
{
  const sd = stateDirFor("corrupt");
  store(sd, ["put", "keep/me", '"original"']);
  const file = path.join(sd, "store", "default.json");
  fs.writeFileSync(file, "{not json");
  const verbs: [string, string[]][] = [
    ["get", ["get", "keep/me"]],
    ["list", ["list", "--json"]],
    ["search", ["search", "original"]],
    ["put", ["put", "keep/me", '"overwrite"']],
    ["delete", ["delete", "keep/me"]],
  ];
  for (const [label, args] of verbs) {
    const r = store(sd, args);
    check(r.rc === 1 && /corrupt \(not JSON\)/.test(r.err),
      `F OK: corrupt store ${label} fails closed named (rc ${r.rc})`);
  }
  check(fs.readFileSync(file, "utf8") === "{not json",
    `F OK: corrupt file never reset or overwritten by any verb`);
  // Hash tamper: well-formed JSON, value edited by hand.
  const sd2 = stateDirFor("tampered");
  store(sd2, ["put", "keep/me", '"original"']);
  const file2 = path.join(sd2, "store", "default.json");
  const parsed = JSON.parse(fs.readFileSync(file2, "utf8"));
  parsed.entries["keep/me"].value = "tampered";
  fs.writeFileSync(file2, JSON.stringify(parsed));
  const tampered = store(sd2, ["get", "keep/me"]);
  const tamperedPut = store(sd2, ["put", "other/key", "1"]);
  check(tampered.rc === 1 && /integrity check/.test(tampered.err) &&
      tamperedPut.rc === 1 && /integrity check/.test(tamperedPut.err),
    `F OK: hash-tampered store refused named on get and put — never served, never reset`);
}

// ---------------------------------------------------------------- G
{
  const sd = stateDirFor("concurrency");
  const distinct = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      cliAsync(["store", "put", `conc/key-${i}`, JSON.stringify({ i }), "--state-dir", sd]).done),
  );
  check(distinct.every((r) => r.rc === 0),
    `G OK: 12 parallel CLI puts all succeed (${distinct.map((r) => r.rc).join(",")})`);
  const listed = store(sd, ["list", "--prefix", "conc/", "--limit", "200", "--json"]);
  check(listed.parsed?.total === 12,
    `G OK: no parallel put lost — all 12 entries present (total ${listed.parsed?.total})`);
  const sameKey = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      cliAsync(["store", "put", "conc/hot", JSON.stringify(i), "--state-dir", sd]).done),
  );
  const hot = store(sd, ["get", "conc/hot"]);
  check(sameKey.every((r) => r.rc === 0) && hot.parsed?.revision === 6,
    `G OK: 6 parallel same-key puts serialize — revision 6, none lost (rev ${hot.parsed?.revision})`);
}

// ---------------------------------------------------------------- H
{
  const sd = stateDirFor("kill");
  submit(sd, "kill1", "kill");
  const driver = cliAsync(
    ["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd], true);
  const saw = await waitFor(
    () => counter(sd).includes("kill-put-rev1"), 60_000, "put + slow exec in flight");
  check(saw, `H OK: put landed, slow exec in flight (counter=${counter(sd).join(",")})`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const survived = store(sd, ["get", "kill/fact"]);
  check(survived.parsed?.value?.text === "survives the kill" &&
      survived.parsed?.revision === 1 && survived.parsed?.putByRunId === "kill1",
    `H OK: entry survives the driver SIGKILL cross-shift with provenance`);
  const drv2 = drive(sd);
  const r = result(sd, "kill1");
  const after = store(sd, ["get", "kill/fact"]);
  check(drv2.rc === 0 && queueStatus(sd, "kill1") === "done" &&
      r.value === "kill:1:survives the kill" &&
      counter(sd).filter((l) => l === "kill-done").length === 1 &&
      after.parsed?.revision === 1,
    `H OK: restart finishes exactly once, put not duplicated (rev ${after.parsed?.revision} counter=${counter(sd).join(",")})`);
}

// ---------------------------------------------------------------- I
{
  const sd = stateDirFor("mock");
  submit(sd, "mock1", "mock-pure", { adapter: "mock" });
  drive(sd, { adapter: "mock" });
  const r = result(sd, "mock1");
  check(queueStatus(sd, "mock1") === "done" && r.value === "mock:1:mock memory:1",
    `I OK: mock storePut/storeGet/storeSearch host-owned (${r.value})`);
  check(store(sd, ["get", "mock/fact"]).parsed?.putByRunId === "mock1",
    `I OK: mock put is real memory, CLI-readable with provenance`);
}

console.log(
  FAILURES.length
    ? `FAIL memory-store: ${FAILURES.length}/${checks} checks failed`
    : `PASS memory-store: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
