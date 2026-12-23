// Grounded-answer trap test workflow (PM 2026-12-23c
// slice 3). Modes: pass (every claim cited, ratio 1),
// partial (minCitedRatio 0.5, one of two claims cited),
// park (uncited claim + unknown source id — parks held for
// override/fail), throw (onFail throw, GroundedAnswerParked
// caught named, unknown-id-only claim too), hostile
// (battery of refused specs caught by name, then one clean
// call), direct-hostile (direct trap() garbage caught),
// kill (groundedAnswer, then slow exec — SIGKILL
// cross-shift leg: the journaled check must not
// re-journal), mock (one pass call).
import {
  exec,
  groundedAnswer,
  type GroundedAnswerResult,
  type GroundedAnswerSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GroundedInput {
  mode: string;
  label: string;
}
export interface GroundedOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { answer?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.answer ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 260)}`;
  }
}

const SOURCES = [
  { id: "doc-alpha", title: "Alpha notes", text: "Alpha says the sky is blue." },
  { id: "doc-beta", text: "Beta says water is wet." },
];

export default function run(input: GroundedInput): GroundedOut {
  const lines: string[] = [];
  if (input.mode === "pass" || input.mode === "mock") {
    const r = groundedAnswer({
      answer: `Sky blue, water wet (${input.label}).`,
      sources: SOURCES,
      claims: [
        { text: "The sky is blue.", sourceIds: ["doc-alpha"] },
        { text: "Water is wet.", sourceIds: ["doc-beta", "doc-alpha"] },
      ],
    });
    return {
      value: `pass:${r.answer}:ratio=${r.citedRatio}:sources=${r.sources.join(",")}:overridden=${r.overridden}:uncited=${r.uncitedClaimIndexes.length}`,
      lines,
    };
  }
  if (input.mode === "partial") {
    const r = groundedAnswer({
      answer: "Half grounded.",
      sources: SOURCES,
      claims: [
        { text: "The sky is blue.", sourceIds: ["doc-alpha"] },
        { text: "RAW-UNCITED-CLAIM-TEXT about purple moons.", sourceIds: [] },
      ],
      minCitedRatio: 0.5,
    });
    return {
      value: `partial:ratio=${r.citedRatio}:uncited=${r.uncitedClaimIndexes.join(",")}:overridden=${r.overridden}`,
      lines,
    };
  }
  if (input.mode === "park") {
    const r = groundedAnswer({
      answer: "Mostly grounded.",
      sources: SOURCES,
      claims: [
        { text: "The sky is blue.", sourceIds: ["doc-alpha"] },
        { text: "RAW-UNCITED-CLAIM-TEXT about purple moons.", sourceIds: [] },
        { text: "Another claim.", sourceIds: ["doc-ghost"] },
      ],
    });
    return {
      value: `park:ratio=${r.citedRatio}:uncited=${r.uncitedClaimIndexes.join(",")}:unknown=${r.unknownSourceIds.join(",")}:overridden=${r.overridden}`,
      lines,
    };
  }
  if (input.mode === "throw") {
    lines.push(attempt("uncited-throw", () =>
      groundedAnswer({
        answer: "Ungrounded.",
        sources: SOURCES,
        claims: [
          { text: "The sky is blue.", sourceIds: ["doc-alpha"] },
          { text: "RAW-UNCITED-CLAIM-TEXT about purple moons.", sourceIds: [] },
        ],
        onFail: "throw",
      })));
    lines.push(attempt("unknown-only-throw", () =>
      groundedAnswer({
        answer: "Ghost cited.",
        sources: SOURCES,
        claims: [{ text: "A claim.", sourceIds: ["doc-ghost"] }],
        minCitedRatio: 0,
        onFail: "throw",
      })));
    const r = groundedAnswer({
      answer: "Clean.",
      sources: SOURCES,
      claims: [{ text: "The sky is blue.", sourceIds: ["doc-alpha"] }],
    });
    lines.push(`clean ratio=${r.citedRatio}`);
    return { value: "throw-done", lines };
  }
  if (input.mode === "hostile") {
    const okClaims = [{ text: "The sky is blue.", sourceIds: ["doc-alpha"] }];
    lines.push(attempt("empty-claims", () =>
      groundedAnswer({ answer: "A.", sources: SOURCES, claims: [] })));
    lines.push(attempt("empty-sources", () =>
      groundedAnswer({ answer: "A.", sources: [], claims: okClaims })));
    lines.push(attempt("duplicate-source", () =>
      groundedAnswer({
        answer: "A.",
        sources: [{ id: "doc-alpha" }, { id: "doc-alpha" }],
        claims: okClaims,
      })));
    lines.push(attempt("ratio-too-high", () =>
      groundedAnswer({ answer: "A.", sources: SOURCES, claims: okClaims, minCitedRatio: 1.5 })));
    lines.push(attempt("ratio-negative", () =>
      groundedAnswer({ answer: "A.", sources: SOURCES, claims: okClaims, minCitedRatio: -0.1 })));
    lines.push(attempt("ratio-nan", () =>
      groundedAnswer({
        answer: "A.", sources: SOURCES, claims: okClaims,
        minCitedRatio: "all",
      } as unknown as GroundedAnswerSpec)));
    lines.push(attempt("secret-field", () =>
      groundedAnswer({
        answer: "A.", sources: SOURCES, claims: okClaims, apiKey: "x",
      } as unknown as GroundedAnswerSpec)));
    lines.push(attempt("secret-source-field", () =>
      groundedAnswer({
        answer: "A.",
        sources: [{ id: "doc-alpha", apiToken: "x" }],
        claims: okClaims,
      } as unknown as GroundedAnswerSpec)));
    lines.push(attempt("secret-claim-field", () =>
      groundedAnswer({
        answer: "A.", sources: SOURCES,
        claims: [{ text: "T.", sourceIds: ["doc-alpha"], password: "x" }],
      } as unknown as GroundedAnswerSpec)));
    lines.push(attempt("unknown-field", () =>
      groundedAnswer({
        answer: "A.", sources: SOURCES, claims: okClaims, strict: true,
      } as unknown as GroundedAnswerSpec)));
    lines.push(attempt("bad-onfail", () =>
      groundedAnswer({
        answer: "A.", sources: SOURCES, claims: okClaims, onFail: "ignore",
      } as unknown as GroundedAnswerSpec)));
    lines.push(attempt("empty-answer", () =>
      groundedAnswer({ answer: "", sources: SOURCES, claims: okClaims })));
    lines.push(attempt("bad-source-id", () =>
      groundedAnswer({
        answer: "A.", sources: [{ id: "has space" }], claims: okClaims,
      })));
    lines.push(attempt("secret-source-id", () =>
      groundedAnswer({
        answer: "A.", sources: [{ id: "apiKey" }],
        claims: [{ text: "T.", sourceIds: ["apiKey"] }],
      })));
    lines.push(attempt("claim-no-sourceids", () =>
      groundedAnswer({
        answer: "A.", sources: SOURCES,
        claims: [{ text: "T." }],
      } as unknown as GroundedAnswerSpec)));
    lines.push(attempt("too-many-claims", () =>
      groundedAnswer({
        answer: "A.", sources: SOURCES,
        claims: Array.from({ length: 129 }, () => ({
          text: "T.", sourceIds: ["doc-alpha"],
        })),
      })));
    const r = groundedAnswer({
      answer: "Clean.", sources: SOURCES, claims: okClaims,
    });
    lines.push(`clean ratio=${r.citedRatio} sources=${r.sources.join(",")}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<GroundedAnswerSpec, GroundedAnswerResult>("groundedAnswer", "just-a-string")));
    lines.push(attempt("direct-unknown-field", () =>
      trap<GroundedAnswerSpec, GroundedAnswerResult>("groundedAnswer", {
        answer: "A.", sources: SOURCES,
        claims: [{ text: "T.", sourceIds: ["doc-alpha"] }],
        cmd: "rm -rf /",
      })));
    lines.push(attempt("direct-secret", () =>
      trap<GroundedAnswerSpec, GroundedAnswerResult>("groundedAnswer", {
        answer: "A.", sources: SOURCES,
        claims: [{ text: "T.", sourceIds: ["doc-alpha"] }],
        password: "x",
      })));
    lines.push(attempt("direct-empty-claims", () =>
      trap<GroundedAnswerSpec, GroundedAnswerResult>("groundedAnswer", {
        answer: "A.", sources: SOURCES, claims: [],
      })));
    lines.push(attempt("direct-duplicate-source", () =>
      trap<GroundedAnswerSpec, GroundedAnswerResult>("groundedAnswer", {
        answer: "A.",
        sources: [{ id: "doc-alpha" }, { id: "doc-alpha" }],
        claims: [{ text: "T.", sourceIds: ["doc-alpha"] }],
      })));
    lines.push(attempt("direct-bad-ratio", () =>
      trap<GroundedAnswerSpec, GroundedAnswerResult>("groundedAnswer", {
        answer: "A.", sources: SOURCES,
        claims: [{ text: "T.", sourceIds: ["doc-alpha"] }],
        minCitedRatio: 2,
      })));
    const r = groundedAnswer({
      answer: "Clean.",
      sources: SOURCES,
      claims: [{ text: "The sky is blue.", sourceIds: ["doc-alpha"] }],
    });
    lines.push(`clean ratio=${r.citedRatio}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const r = groundedAnswer({
      answer: "Grounded before the kill.",
      sources: SOURCES,
      claims: [{ text: "The sky is blue.", sourceIds: ["doc-alpha"] }],
    });
    const slow = exec({
      cmd: "sh",
      args: ["-c", "sleep 8; printf slow-done"],
    });
    return { value: `kill:ratio=${r.citedRatio}:${slow.stdout}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
