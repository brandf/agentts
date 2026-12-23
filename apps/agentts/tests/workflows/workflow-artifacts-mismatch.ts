// Typed artifacts mismatch consumer (backlog slice 16): a
// SEPARATE workflow getting "report" as OtherReport — the
// stored Report value must refuse named
// ArtifactTypeMismatch at the get call site (caught here),
// never be delivered. Same-name different-type gets inside
// ONE workflow are an extraction conflict by design, so the
// mismatch leg lives in its own file, like a real second
// consumer whose type drifted from the producer's.
import { getArtifact } from "../../src/agentts";

export interface RunInput {
  mode: string;
}

export interface OtherReport {
  title: string;
  verdict: string;
}

export interface RunResult {
  verdict: string;
  errorName: string;
  errorMessage: string;
}

export default function run(_input: RunInput): RunResult {
  try {
    const other = getArtifact<OtherReport>({ name: "report" });
    return { verdict: other.verdict, errorName: "", errorMessage: "" };
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return {
      verdict: "",
      errorName: rec.name ?? "Error",
      errorMessage: rec.message ?? String(e),
    };
  }
}
