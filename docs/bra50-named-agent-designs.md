# BRA-50 — named-agent routing: designs (Phase A)

**Item:** BRA-50 named-agent routing (r3 speed batch, item 2). **Phase:** A — designs only.
**Filing:** Feature 3, "named agents design (BRA-50)", BACKLOG.md line 2919, High, est 2,
parent AgentTS product features / BRA-50. BRA-50 is built ONCE, in this batch, in the r3
speed position; the Feature 3 listing is the design step inside the item, not a second item.
(The duplicate-listing filing at BACKLOG.md line 3568 is open, owned by the PM; this doc
does not resolve it and does not double-count BRA-50.)
**Copy:** `~/workspace/agentts-copy-r3-bra50`, copied from live 2026-11-29T01:53:18Z,
manifest 1,350 files. **Live baseline at copy time:** 83 sections / 6,628 OK,
runId BRA111-TRIAL-RUNNER-MERGE, updatedAt 2026-11-29T00:42:05.458Z (verified fresh from
the live baseline record at copy time, summed from the per-section file).
**Status:** Phase A complete. Phase B (implementing the picked design) starts only when the
pick lands. The pick point: the designs go to the Director (who brings them to Brandon if
he wants the pick) — if the pick comes back inside the batch window, Phase B implements
the picked design in this batch; if the pick is reserved or slow, Phase A lands as the
deliverable and Phase B follows in the next batch with its dependency recorded as
"pick received". The lead does not pick designs.

## 0. The problem, in one paragraph

A workflow today can address a *role* and a *session*, but it cannot address an *agent*.
A trap names a handler slot — a (kind, owner) pair — and the scheduler routes it to
whichever worker currently holds that session. If the agent behind the session restarts,
its session changes, and anything addressed to the old session is addressed to a dead
thing until a human reassigns it. BRA-50 adds a persistent identity — a *name* — that a
trap or job can address directly, so "ask Meroki" keeps meaning the same agent across
restarts, replacements, and shifts, while the slot-targeted trap model keeps working
exactly as it does today.

## 1. The current model, verified from the code (the ground the designs stand on)

Every claim in this section was read from the copy at
`~/workspace/agentts-copy-r3-bra50`. File references are to the copy.

**Traps.** A workflow calls `trap<Input, Output>(type, arg)`; the host interprets the
trap and the adapter answers it (`src/adapter.ts`: the host owns trap interpretation;
the adapter answers the trap types). Trap types include `"job"`, `"exec"`, `"gate"`,
`"sleep"`, `"cron"`, `"decide"` (`tests/workflows/workflow-trap-types.ts`).

**The slot.** There is no literal `slot` type in the code. The brief's "handler slot,
bound slot→role→session" is the (kind, owner) pair, and each half is a real mechanism:

- **kind → role/workflow.** The lead loop's dispatch table maps a kind to a focused
  workflow: `DispatchTableEntry { workflow, inputBuilder?, parallel }`
  (`workflows/library/lead-loop.ts`). A `LoopJob { jobId, kind, owner, bucket, fields,
  waitsOn? }` carries the kind as the dispatch-table key and the owner as the owning
  session. The role loops (`workflows/library/role-loops.ts`) are per-role thread tables
  *as data*: a thread whose kind is in the dispatch table calls into that focused
  workflow; a thread whose kind is absent is a lead job. The table never names a
  workflow file — the dispatch table carries the file paths — so the table and dispatch
  can never drift silently.
- **owner → session.** The host stamps the session onto the trap arg as `targetSession`
  at dispatch (`src/host.ts:5177–5238`: "session rides the trap arg as `targetSession`
  so the enqueueing adapter stamps [it]"). The server records it at `/enqueue`
  (`src/agentts-worker.ts:874`).

**The scheduler (BRA-160).** A shared queue with an owner tag, not per-owner queues
(`src/scheduler.ts`, header — the settled design). The rules that matter for naming:

- Decide traps are **owner-only**: only the owning lead's workers answer a decide for
  its run. Job/exec traps are **owner-preferred**: the owner claims them first; if the
  owner is idle, other loopers may claim them — a slow owner never stalls the pipeline.
- **Priority dominates owner preference**: the owner partition happens INSIDE the best
  effective-priority tier, never above it. Inside the tier: the worker's own queue
  first, then untargeted jobs (the common pool), then a steal from the deepest
  other-owner queue. Stealing is the last resort, exactly the OS semantic.
- Run queues are a **selection view** over the single shared queue (partition by
  `targetSession`), not a second store.
- **Dead-owner trigger — settled by the Director, not open to re-settle**: primary =
  lease expiry on the owner's claimed jobs (engine-observable, fast, no new
  machinery); secondary = the Director's supervision check (a lead-loop step, not
  engine — the Director reassigns; the engine exposes liveness via GET /owners and
  `detectDeadOwners`). **The engine never reassigns by itself.**
- **Reassignment retagging (settled):** the host re-derives the owner tag on every
  dispatch but server dedup keeps the FIRST tag. Reassignment explicitly rewrites the
  deduped jobs' tags in place — rewriting a job's `targetSession` IS rewriting the
  deduped job's tag (`src/agentts-worker.ts:999–1000`); a later re-dispatch adopts the
  job with the NEW tag even when the re-dispatching host still carries the old one.
  The rewrite lives in the server's reassign operation, not the scheduler.

**The worker registry (BRA-213).** The server's record of which workers exist, who owns
them, and whether they are alive (`src/worker-registry.ts` — pure, derived from the
worker store plus the jobs map, never self-reported):

- A worker presents a stable worker id AND its owner session at get-job
  (`WorkerInfo.ownerSession`, set by the server's `touchWorker` — **last presentation
  wins**; a worker id is a handle, the owner is whoever currently presents it).
- A worker with no recorded owner is a **legacy worker** (null owner): it takes
  untargeted jobs and steals, but **never an owner-tagged decide**.
- **Registration** (POST /register-worker): a lead registers a worker (workerId +
  owner) when spawning it. A worker with NO owner is **refused at registration,
  loudly (400)** — an unowned worker must never claim an owner-tagged job.
- A **closed worker cannot re-register (409)**: closed is terminal — spawn a new
  worker id instead. The record PERSISTS with status closed (history, not deletion).
- A worker is **dead** after `WORKER_DEAD_AFTER_MS = 300_000` (5 min) without a
  sight (no get-job, heartbeat, or completion). Silence is the signal.

**Affinity (BRA-48/49).** The warm-affinity worker per spec; a job inside its hold
window (default 2 s) whose affinity worker is a DIFFERENT worker is not takeable at
all ("held-for-other"). The hold is bounded: after it expires the job is takeable by
anyone, so an offline specialist delays the fallback by at most the hold window, never
blocks it.

**What is missing — the gap BRA-50 closes.** Nothing in the model above names a
persistent agent. `targetSession` names a session, and sessions die on restart; the
worker id is a handle whose owner is whoever last presented it, so it names whoever
holds the handle now, not a stable identity; the dispatch table names kinds and roles,
not agents. A name must be a record that outlives a session, resolves to whatever
session currently holds the agent, and refuses loudly when it names nothing.

## 2. Design 1 — Registry-resolved names (name → current session, at the edge)

**Mechanism.** Names are registered in the worker registry (BRA-213) as a new record
type: `name → workerId + ownerSession + registeredAt + lastSeenAt`. A trap/job names an
agent by name (`targetName` on the trap arg, alongside `targetSession`). At enqueue, the
host resolves the name through the registry to the current session and stamps
`targetSession` exactly as today — the scheduler is untouched. Names are a resolution
step at the edge, not a new dispatch mechanism. The registry is the single source of
truth for "which session holds this name right now", the same way it already is for
"which workers exist and who owns them".

**How a name resolves to a session.** `targetName` → registry lookup → the record's
current `ownerSession` → stamped as `targetSession` on the enqueue. Resolution happens
once, at enqueue, by the host — the same place `targetSession` is stamped today
(`src/host.ts:5177–5238`). The job thereafter is an ordinary owner-tagged job; every
downstream rule applies unchanged.

**How identity + context persist across runs.** The name record persists in the registry
(the way a closed worker record persists as history). The session it points at changes
when the agent restarts: the new incarnation registers / presents under the same name,
and last-presentation-wins (the registry's existing rule for `ownerSession`) moves the
pointer. The agent's context is the session context the scheduler already treats as a
cache (repo layout, what works, pitfalls, reviewer prefs — `src/scheduler.ts` header);
a named agent's *standing* context (its role, its brief, its thread table) lives in
the role loop's input, not in the process, so a restart loses at most the warm cache,
never the identity.

**How it coexists with slots.** Unchanged, by construction. Slots (dispatch-table kinds)
are untouched; a name is a refinement of the owner tag, not a replacement for it. A job
may carry kind (slot) AND name; the scheduler's owner partition still applies, with the
name-resolved session as the tag. A named decide is owner-only; a named job/exec is
owner-preferred — exactly today's rules, with the tag supplied by name resolution
instead of by the run's owner. A job with no name behaves exactly as today.

**What breaks if a named agent goes dark.** Two cases, both already covered:

- *Unknown name (never registered):* refuses at enqueue, loudly (400, the same shape
  as the unowned-worker registration refusal) — never silently untargeted, never
  silently re-routed to another agent.
- *Known name, dead session (no live workers behind it):* the job waits in the queue
  tagged to a dead session. The dead-owner trigger already covers it: lease expiry on
  the claimed jobs (primary) plus the Director's supervision check (secondary). The
  engine never reassigns by itself; the Director reassigns, and the reassign operation
  rewrites the deduped jobs' tags in place — a name re-resolution hook can reuse that
  rewrite (on reassign, re-resolve the name and re-stamp). The failure is named in the
  report (the name, the last-seen session, the silence duration), not silently
  re-routed.

**What it costs in routing-table state.** One registry record per name: name, workerId,
ownerSession, registeredAt, lastSeenAt. No new store (the registry already exists), no
scheduler change, no protocol change. One lookup at enqueue per named job. State is
small and bounded by the number of named agents, and it is the same shape of record
the registry already keeps for workers.

**Portability.** The registry is the shared record for this fleet; another fleet gets
names by running the same registry with the same record type. Nothing in the design
names a role, a chat, or a fleet-specific session — a name is a string, a workerId is a
handle, a session is an opaque id. A second fleet adopts it by adopting the record,
not by porting fleet-specific wiring.

**§C test shape (what Phase B proves).** A trap/job naming a registered agent resolves
to the session that runs it (the job is claimed by a worker presenting that session);
an unknown name refuses loudly at enqueue; a named agent going dark is named in the
report (name + last-seen session + silence), not silently re-routed; slot-targeted
traps keep working alongside names (a job with kind and no name routes exactly as
today; a job with kind and name routes to the named session inside that kind).

**Pros.** Smallest blast radius that keeps names dynamic (restarts don't stale the
binding — last presentation wins, the registry's existing rule). Reuses the settled
BRA-160/BRA-211 enforcement wholesale (decide owner-only, job/exec owner-preferred,
priority dominates, steal as last resort) instead of re-proving a new scheduler
partition. The trust surface is the existing registration endpoint (a name binds to a
workerId at registration, refused loudly when unowned — the same 400 as today). The
dark-agent case is already covered by the dead-owner trigger with no new liveness
signal.

**Cons.** Resolution happens at enqueue, so a name that moves mid-flight (the agent
restarts between enqueue and claim) leaves the job tagged to the stale session — the
dedup tag keeps the first tag (BRA-160's settled rule), so the job waits for the stale
session until the dead-owner trigger fires or the Director reassigns. Mitigation: a
name re-resolution hook on the existing reassign rewrite (re-resolve the name and
re-stamp the deduped job's tag in place). The mitigation is a small, well-bounded
addition to an operation that already exists — but it is a real addition, not free.

## 3. Design 2 — Name as a first-class routing key in the scheduler

**Mechanism.** Jobs carry `targetName` end-to-end (never resolved at enqueue). The
scheduler gains a name partition: inside the best priority tier, a worker claims jobs
whose `targetName` matches a name the worker currently presents (workers present their
names at get-job alongside `ownerSession`). Decide-by-name is name-only; job/exec-by-
name is name-preferred with steal-after-idle — the same shape as owner routing, one
partition deeper.

**How a name resolves to a session.** It doesn't — that is the point. The name IS the
routing key. The session is never named by the job; whichever worker currently presents
the name claims the job. Restarts cannot stale the binding because there is no binding
to stale: the new incarnation presents the same name and claims the same jobs.

**How identity + context persist across runs.** The name is the routing key itself, so
identity persists by definition — it never becomes a session id. Context persists in
the name's own record (the run ledger / a name-scoped state dir), not in the worker
process: the ledger already records per-run stage times and bottleneck calls keyed by
run, and a name-scoped view of it is the agent's memory across runs.

**How it coexists with slots.** The name partition sits inside the owner partition
(name first, then owner, then untargeted, then steal) — name and owner are two keys on
the same job, and a job carrying both must match both (the named agent inside the
owning session). Slots (kinds) are orthogonal: the dispatch table still maps kind →
workflow; the name selects WHICH worker runs it, the kind selects WHAT runs.

**What breaks if a named agent goes dark.** A named job with no presenting worker
waits. The dead-owner trigger does NOT cover names (it watches owner sessions), so
this design needs a name-liveness signal of its own: names report `lastSeenAt`; a name
silent for `WORKER_DEAD_AFTER_MS` is dead; the Director's supervision check extends to
names, or the job escalates to the lead after a bounded wait — held, not failed.
Unknown name refuses at enqueue (the registry knows all names) — same loud refusal as
Design 1.

**What it costs in routing-table state.** A scheduler change (new partition + new
decision reasons), a worker-protocol change (workers present names at get-job), a
name-liveness record (`lastSeenAt` per name), and a new test surface (§D cases for
name routing, name steal, dark name). The scheduler is the hot path and the
pure-module boundary must be kept: the new partition is pure selection data, the
server still owns the store and the journal.

**Portability.** The name partition is fleet-agnostic (a name is a string; the partition
is a selection rule). But the trust part is not free: a worker could present ANY name,
so name presentation needs registration binding name→workerId — which is Design 1's
registry anyway, for the trust part. Design 2 contains Design 1's registry plus a
scheduler change.

**§C test shape.** A named job is claimed only by a worker presenting that name; a
named decide is never claimed by another worker even when the named worker is idle
(name-only, no steal for decide); a named job/exec is stolen only after the named
worker is idle past the bound (name-preferred, steal as last resort); priority still
dominates the name partition (an Urgent untargeted job beats a Medium named job for a
cold worker); a dark name escalates after the bounded wait, held not failed.

**Pros.** The most correct in the limit: names never stale, even mid-flight, because
there is no resolution step to go stale. The routing key is the identity, so identity
and routing cannot drift apart.

**Cons.** Biggest blast radius of the three. The scheduler's priority-dominates-owner
invariant must be re-proven with the name partition inside it; the pure-module
boundary, the decision journal, and the §D proof cases all grow. The name-liveness
signal is new machinery (the dead-owner trigger does not cover names). And the trust
surface still needs Design 1's registry — Design 2 does not remove the registry, it
adds a scheduler partition on top of it. The marginal gain over Design 1 is exactly
the mid-flight staleness window (enqueue → claim), which is short and already has a
mitigation (re-resolution on reassign).

## 4. Design 3 — Name as a dispatch-table alias (name → kind + owner, in the loop input)

**Mechanism.** Names live in the dispatch table: a new entry type maps a name to
`{kind, owner}` — a name is an alias for a (slot, session) pair, declared in the role's
thread table / loop input. A trap/job naming an agent resolves through the table the
loop already carries: name → the workflow kind it runs + the session that owns it. No
new store, no scheduler change, no protocol change — the resolution is data in the
loop input, versioned with the loop's own filing.

**How a name resolves to a session.** Through the table: the loop input declares
`name → {kind, owner}`; dispatch resolves the name to the entry and proceeds exactly
as if the job had named the kind and the owner directly. The resolution is a map read
in the loop, not a registry lookup.

**How identity + context persist across runs.** The name is declared in the loop's
table, which is the fleet's standing configuration (like `role-loops.ts`); a name
survives restarts because it names a role+slot, not a process. Context persists in the
role's thread state (the loop's own journal), not in the agent process.

**How it coexists with slots.** This is the most slot-native design — a name IS a slot
alias. The slot-targeted trap model is unchanged; the name is just a second key into
the same table. A job can address a slot by kind or by name; both resolve to the same
dispatch entry.

**What breaks if a named agent goes dark.** The name resolves to a session with no live
workers → the same as today's dead-owner case (lease expiry + Director supervision).
The name itself never goes dark in the table — it always resolves; only the session
behind it can be dead, which the existing machinery already handles. Unknown name
refuses at dispatch (the table knows all names) — loudly, at the loop, not silently
untargeted.

**What it costs in routing-table state.** A table entry per name (name, kind, owner) in
the loop input; the loop's dispatch resolution gains a name lookup (one map read). No
new store, no new liveness signal, no scheduler change. Smallest state cost of the
three.

**Portability.** The table is fleet configuration, so a second fleet adopts names by
declaring its own table — portable as data. But the names are bound to the loop's
configuration: renaming or adding a name is a loop-input change (a filing + a loop
edit), not a runtime registration.

**§C test shape.** A name in the table resolves to its (kind, owner) entry and the job
dispatches to that workflow under that owner; a name absent from the table refuses
loudly at dispatch; a job addressing a kind directly still routes exactly as today;
the table and dispatch cannot drift (the loop checks dispatch's resolution, the way
it already does for kinds).

**Pros.** Cheapest: no new store, no new liveness signal, no scheduler change, no
protocol change. The name is versioned with the loop's own filing, so it is reviewed
the same way any loop change is.

**Cons.** Names are bound to loop configuration, so names cannot be created at runtime
— a name needs a table entry first, and a one-off instruction naming a new agent would
need a filing + a loop edit before it could run (the workflow-coverage direction says
a one-off instruction becomes a workflow on the fly; Design 3 makes naming the agent
inside it a configuration change, not a runtime act). The name→session binding is
static in the table, so if the agent's session changes (restart with a new session
id), the table is stale until edited — the "last presentation wins" dynamism of the
registry is lost. Mitigation: the table maps name → workerId (the stable handle)
instead of session, and the registry resolves workerId → current ownerSession at
dispatch — which is a hybrid with Design 1's registry for the last hop, and concedes
that the static table alone is not enough. And Design 3 answers "how does a workflow
address a role" (which slots already do) more than "how does a workflow address a
persistent agent" — a name that is just an alias for a slot adds no identity beyond
the slot.

## 5. Recommendation — Design 1, registry-resolved names

**Recommended: Design 1.** The justification, not the assertion:

- **It is the only design that makes a name a persistent identity with dynamic session
  resolution.** Design 3's name is static configuration; Design 2's name is dynamic
  but pays for it with a scheduler change. Design 1's name is a registry record whose
  session pointer moves on last presentation — the registry's existing rule — so a
  restart moves the pointer with no filing, no edit, and no re-proof.
- **It reuses the settled enforcement wholesale.** Decide owner-only, job/exec
  owner-preferred, priority dominates, steal as last resort, dead-owner trigger,
  reassign rewrites the deduped tag in place — all settled by BRA-160/BRA-211 and the
  Director's rulings, all re-proven by their existing §D cases. Design 1 adds a
  resolution step at the edge and reuses every one of those rules; Design 2 re-proves
  the scheduler's central invariant with a new partition inside it.
- **The trust surface already exists.** Registration binds workerId → owner today and
  refuses unowned workers loudly (400). Binding name → workerId at the same endpoint
  is the same shape of check, not a new trust model. Design 2 needs this binding too
  (a worker could otherwise present any name) — Design 2 contains Design 1's registry
  plus a scheduler change, so Design 1 is strictly the smaller step that still closes
  the gap.
- **The dark-agent case is already covered.** The dead-owner trigger (lease expiry +
  Director supervision) handles a named agent going dark with no new liveness signal,
  because after resolution the job is an ordinary owner-tagged job. Design 2 needs a
  new name-liveness signal; Design 3 needs nothing new but also adds no identity.
- **The one real weakness has a bounded mitigation.** The enqueue→claim staleness
  window (a restart between enqueue and claim leaves the job tagged to the stale
  session) is real, short, and mitigated by a name re-resolution hook on the existing
  reassign rewrite — re-resolve the name and re-stamp the deduped job's tag in place,
  the operation BRA-160 already settled. If that mitigation proves insufficient in
  practice (stale-tagged jobs piling up behind restarts), Design 2 is the measured
  next step: it removes the resolution step entirely. Design 1 does not foreclose
  Design 2; it is the step that earns the evidence for whether Design 2 is needed.
- **It is portable as a record, not as wiring.** A second fleet adopts the name record
  type in its registry. It does not need this fleet's roles, its loops, or its
  sessions.

**What Phase B builds (Design 1, when the pick lands):** the name record type in the
worker registry + the registration binding (name → workerId, refused loudly when
unowned or unknown); the `targetName` trap-arg field and the host's enqueue-time
resolution to `targetSession`; the re-resolution hook on the reassign rewrite; the §C
tests from §2 (resolve, unknown-name refusal, dark-name report, slot coexistence). The
scheduler, the dispatch table, the worker protocol, and the dead-owner trigger are
untouched.

## 6. Hard questions, derived fresh from this design's context (with answers)

- **(1) A name is a persistent identity — who owns the name, and what stops two
  agents claiming it?** Registration owns it: a name binds to one workerId at
  registration, and a second registration of the same name to a different workerId is
  refused loudly (409, the same shape as closed-worker re-registration). The name is
  released only by an explicit close (the record persists as history, like a closed
  worker). A name is never silently stolen.
- **(2) The scheduler is pull-based (a worker asks for work). If a named job is
  owner-preferred, can a *different* worker steal it while the named agent is briefly
  busy — and is that a violation of "ask Meroki"?** For decide, no: decide-by-name is
  name-only (owner-only, today's rule), never stolen. For job/exec, yes — owner-
  preferred means the owner claims first and others may claim when the owner is idle,
  exactly as today. That is the settled semantic, not a violation: the name guarantees
  the job goes to the named agent *when it is available to take it*; it does not
  guarantee the pipeline stalls waiting for it. If a caller needs the named agent and
  no substitute, it uses a decide trap (owner-only), not a job trap.
- **(3) What happens to a named job when the named agent's *shift ends* (a new
  incarnation with a new worker id, not just a restart)?** The new incarnation
  registers under the same name; last presentation wins moves the pointer. The old
  worker id's record persists as history. The job is claimed by the new incarnation.
  If no incarnation registers, the name resolves to a dead session and the dead-owner
  trigger covers it (§2). The name is the continuity; the worker id is the handle.
- **(4) Does naming an agent let a workflow bypass the slot model — address an agent
  that has no role, no thread, no dispatch-table entry?** No. A name resolves to a
  session; the *work* still dispatches through the kind (slot) and the dispatch table.
  A named job with a kind the loop does not know is refused the way an unknown kind
  is refused today. Names select the worker; kinds select the work. Neither bypasses
  the other.
- **(5) Who watches the watchers — the registry is now the source of truth for names.
  What if the registry itself is wrong (a stale pointer after a crash)?** The registry
  is derived from the worker store plus the jobs map, never self-reported — the same
  property that makes it trustworthy for workers makes it trustworthy for names. A
  stale pointer is corrected the same way a stale owner is: the next presentation
  wins, and the dead-owner trigger (lease expiry) bounds how long a stale pointer can
  hold a job. The registry is not a new single point of failure; it is the existing
  one, extended by one record type.
- **(6) Portability check — does any design assume this fleet's roles, its chats, or
  its sessions?** Design 1 assumes only the registry, the host's enqueue-time stamp,
  and the scheduler's owner tag — all engine mechanisms, none fleet-specific. A second
  fleet with the same engine adopts the name record and nothing else. Design 3 is the
  least portable in practice: its names live in this fleet's loop input, so a second
  fleet must re-declare every name.
