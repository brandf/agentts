#!/usr/bin/env bun
// Streaming job worker fixture (backlog slice 15): writes
// progress protocol lines + a plain stderr line (with sleeps,
// so live delivery is provable), then prints the result JSON
// on stdout — the result channel, never streamed.
const payload = JSON.parse(process.argv[2] ?? "{}");
const n = payload?.input?.n ?? 0;
console.error(`agentts-progress: starting n=${n}`);
await Bun.sleep(700);
console.error(`agentts-progress: {"phase":"half","n":${n}}`);
console.error("plain stderr note");
await Bun.sleep(700);
console.error(`agentts-progress: finishing`);
console.log(JSON.stringify({ value: `streamed-${n}` }));
