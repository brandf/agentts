// Shared rubric-shape check (review-push second batch, item 3).
//
// One helper, used by every `resolveRubric` implementation
// (presentations, improve-loop) and by call sites that pass an inline
// rubric straight to `judgeFixLoop` (the daily briefing's step-7
// rubric), so the check is written once instead of duplicated per
// module.
//
// It lives in its own module — deliberately NOT in judge-fix-loop.ts:
// that module's generic job definitions (`judgeFixLoop<X, R>` and its
// `JudgeInput`/`FixInput`/`RubricUpdateInput` contracts) are pulled
// into the extraction closure of any workflow that imports it, and
// the M2 checker then demands a `judgeFixLoop` call site with
// explicit type arguments in that closure to specialize them.
// improve-loop.ts never calls `judgeFixLoop`, so importing the helper
// from judge-fix-loop.ts broke its extraction with "unresolved type
// parameter X/R" — this neutral module (no jobs, no generics, no
// traps) can be imported by any workflow without that cost.

/** Describe the defect in a rubric value, or null when the shape is
 * valid: the value must be an object with a `criteria` array and a
 * numeric `threshold` — the same checks the file-reference paths
 * apply to parsed rubric JSON. Element types are NOT checked: the
 * file path never checked them (string criteria in presentations and
 * the briefing, `{name, description}` objects in improve-loop), and
 * the check must stay the same check on both paths. The caller
 * throws with its own wording naming the defect; the file paths keep
 * their existing "must be a JSON object" message byte-for-byte. */
export function rubricShapeDefect(value: unknown): string | null {
  if (!value || typeof value !== "object") return "not an object";
  if (!Array.isArray((value as { criteria?: unknown }).criteria)) return "criteria is not an array";
  if (typeof (value as { threshold?: unknown }).threshold !== "number") return "threshold is not a number";
  return null;
}
