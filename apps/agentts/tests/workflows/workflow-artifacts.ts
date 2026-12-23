// Typed artifacts by name test workflow (backlog slice 16).
// Modes:
//  - "put": putArtifact<Report> "report" with input.score.
//  - "get": getArtifact<Report> "report" (latest).
//  - "get-pinned": getArtifact<Report> "report" version 1.
//  - "put-get": put then get in one run (round-trip).
//  (mismatch-get lives in workflow-artifacts-mismatch.ts —
//   same-name different-type gets in one file conflict at
//   extraction by design.)
//  - "bad-put": put a value violating Report (cast) — host
//    refuses named at put, caught, nothing written.
//  - "missing-get": get "never-put" — ArtifactRefusal caught.
//  - "hostile-name": putArtifact with a traversal name.
//  - "put-exec": put, then a slow counter exec — the
//    kill/restart leg (driver SIGKILLed after the put;
//    restart replays the put answer, no duplicate version).
//  - "cli-get": getArtifact<Report> "cli-report" (CLI put).
declare function trap<I, O>(type: string, arg: unknown): O;
import { exec, getArtifact, putArtifact } from "../../src/agentts";
import type { ArtifactRef } from "../../src/agentts";

export interface RunInput {
  mode: string;
  score?: number;
  counterFile?: string;
}

export interface Report {
  title: string;
  score: number;
  tags: string[];
}

export interface RunResult {
  ref: ArtifactRef | null;
  report: Report | null;
  errorName: string;
  errorMessage: string;
}

function blank(): RunResult {
  return { ref: null, report: null, errorName: "", errorMessage: "" };
}

export default function run(input: RunInput): RunResult {
  const out = blank();
  try {
    if (input.mode === "put" || input.mode === "put-get" || input.mode === "put-exec") {
      out.ref = putArtifact<Report>({
        name: "report",
        value: { title: "weekly", score: input.score ?? 7, tags: ["a", "b"] },
      });
      if (input.mode === "put-get") {
        out.report = getArtifact<Report>({ name: "report" });
      }
      if (input.mode === "put-exec") {
        exec({
          cmd: "sh",
          args: [
            "-c",
            'printf "run\\n" >> "$1"; sleep 3; printf "done\\n"',
            "sh",
            input.counterFile ?? "",
          ],
        });
        out.report = getArtifact<Report>({ name: "report" });
      }
      return out;
    }
    if (input.mode === "get") {
      out.report = getArtifact<Report>({ name: "report" });
      return out;
    }
    if (input.mode === "get-pinned") {
      out.report = getArtifact<Report>({ name: "report", version: 1 });
      return out;
    }
    if (input.mode === "cli-get") {
      out.report = getArtifact<Report>({ name: "cli-report" });
      return out;
    }
    if (input.mode === "bad-put") {
      out.ref = putArtifact<Report>({
        name: "report",
        value: { title: "weekly", score: "high", tags: [] } as never,
      });
      return out;
    }
    if (input.mode === "missing-get") {
      out.report = getArtifact<Report>({ name: "never-put" });
      return out;
    }
    if (input.mode === "hostile-name") {
      out.ref = putArtifact<Report>({
        name: "../escape",
        value: { title: "x", score: 1, tags: [] },
      });
      return out;
    }
    if (input.mode === "hostile-direct") {
      // Direct trap bypassing the wrappers with a garbage op:
      // the host refuses named, nothing written or read.
      trap<Report, ArtifactRef>("artifact", { op: "delete", name: "report" });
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
