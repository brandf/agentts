// heartbeat-interval — the worker-loop lease-extension heartbeat schedule.
//
// The renewal must beat the lease structurally: the heartbeat fires at
// most leaseMs/3 after the claim, so the lease is extended well before
// it expires. The floor is 100ms (not 1000ms): with a 1000ms floor the
// invariant broke for leases under 3000ms — for a 1000ms lease the beat
// was 1000ms, exactly the lease, so the first renewal was scheduled at
// the expiry instant and the server sweep re-queued the job before the
// heartbeat could extend it (defect 29, BRA-213 D-K kill test). With
// the 100ms floor the invariant holds for every lease the server grants
// at 300ms and above (the smallest lease in use is 300ms); below 300ms
// the beat is 100ms, still 10x faster than the old floor.
export function heartbeatIntervalMs(leaseMs: number): number {
  return Math.min(30_000, Math.max(100, Math.floor(leaseMs / 3)));
}
