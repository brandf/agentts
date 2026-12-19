# Morning Report Rubric (v0.3)

**Status:** v0.3, recalibrated Nov 25, 2026 from Brandon's blind verdicts
(trial wins 3 of 3, Nov 24, 2026 — concise preferred, verbose rejected).
The loop's appended sentences were NOT adopted — they assert compliance
rather than guiding the drafter. The genuine improvements from the review
are in the change log below.

**How it is used:** the drafter and the judges read the same text.
Threshold is a separate numeric input to the workflow (default 0.8),
not something parsed from this file.

**Scale:** 0–10 per graded question. Each question defines what 0, 5, and
10 mean. **Interpolate:** a 7 means between the 5- and 10-anchors, closer
to 10; say in one line which side of each anchor it falls on and why. Do
not round to 0, 5, or 10 unless the edition genuinely matches an anchor.
Score each question independently.

## Scope

**In scope:** one daily edition of the AI research briefing — at least five
papers from the arXiv window (default 2 days), all verified on their own
arXiv abstract pages, deduped against the seen list, across Brandon's
interest areas: LLM architecture, transformers and attention techniques,
context compression, vision / multimodal models, diffusion models,
speculative decoding — with depth-axis looped / recurrent transformers
(weight-tied depth recurrence, Huginn-style) as a standing high-interest
topic, explicitly NOT time-axis latent CoT.

**Out of scope:** papers already covered in a prior edition; papers
outside the interest areas unless they bear directly on them; anything
that is not a research paper (announcements, blog posts, tweets).

**What "good" means, in one line:** every paper's key claims carry real
numbers with baselines, the mechanism is explained well enough to
reproduce the idea, relations name specific prior papers Brandon has
read with the actual connection and link to them, insights go beyond the
abstract, and limitations are honest and specific — all in concise form,
~300–500 words per paper, because the edition is a morning briefing, not
a report. Reference standard: the Nov 20–22, 2026 trial editions —
~350–420 words per paper, ~1.6–1.9 number-bearing bullets per paper.

**Calibration:** the Nov 20–22 trial editions (~350–420 words/paper,
~1.6–1.9 number-bullets/paper) pass this rubric; the Nov 18–22 cron
editions (~1,300–2,000 words/paper, ~5.3–7.0 number-bullets/paper) fail
it on verbosity — the 0.8 threshold sits between them. Length is not
depth: more words per paper scores lower, not higher, past the concise
band.

**Generality:** this rubric generalizes across days' editions of the
same report; it does not claim to judge other kinds of morning report.

## Selection perspective

### Graded questions

**S1. Must-read is the most consequential paper of the day.**
- **0:** Must-read is arbitrary, or the top-ranked paper by topic fit
  with no significance argument. No justification, or a justification
  that could apply to any paper.
- **5:** Must-read is a strong paper and the scope note argues for it,
  but a stronger candidate was cut or ranked below it without reason.
- **10:** Must-read is the single most consequential paper — it changes
  what Brandon should believe or do (reverses published claims,
  reframes a program, opens a direction) — and the scope note says why
  in one or two sentences.

**S2. Selection covers the day's consequential papers, not just the
topical ones.**
- **0:** Selection is keyword-topic fit only. A consequential paper in
  the window was never a candidate (not discovered, or ranked below the
  read cutoff on topic score alone).
- **5:** Most consequential papers selected, but one was missed or a
  marginal topical paper took a slot a consequential one should have
  had.
- **10:** Every consequential paper in the window is selected or named
  in the scope note's cut list with a one-line reason. Nothing
  consequential is silently absent.

**S3. At least five papers, deduped, verified.**
- **0:** Fewer than five papers, or a paper already covered in a prior
  edition, or a paper whose claims were not verified on its own arXiv
  page.
- **5:** Five or more papers, deduped and verified, but the window or
  the dedupe is not stated in the scope note.
- **10:** Five or more papers, all verified on their own arXiv pages,
  deduped against the seen list, with the window and the dedupe stated
  in the scope note (including named exclusions with reasons).

### Open-ended questions

- Which consequential paper in the window did this edition miss, and
  why would it have mattered?
- If you had to cut one selected paper and promote one cut paper, which
  and why?

## Depth perspective

### Graded questions

**D1. Key findings carry real numbers with baselines and comparators.**
- **0:** No numbers, or bare digits with no baseline ("improves
  accuracy by 5%").
- **5:** Numbers present but mostly without comparators, or the numbers
  are from the abstract only and never from the full text.
- **10:** Every key claim carries numbers with baselines/comparators
  ("FlashAttention 2,830 MB / 144.9 ms vs. DiJiang 4,085 MB / 157 ms";
  "softmax 79.8, Hedgehog 77.7 (−2.1)"), drawn from the full text
  where available, with seed/variance noted where the paper gives it.

**D2. Mechanism is explained well enough to reproduce the idea.**
- **0:** One-line summary of what the paper claims ("a new attention
  mechanism"), or the abstract restated.
- **5:** The mechanism is described, but a key step is missing or
  hand-waved — a reader could not reconstruct the idea.
- **10:** The mechanism is explained with its moving parts (equations,
  algorithm steps, design choices and why each was made) so a reader
  could reproduce the idea. Reference: the Nov 18 "How it works"
  sections.

**D3. Depth is analysis, not extraction — in concise form.**
- **0:** Sections are extracted sentences from the fetched text —
  abstract sentences repeated as findings, insights, or limitations —
  or the section is long without adding evaluation (restatement in
  more words).
- **5:** Some analysis, but findings read as a summary of the paper
  rather than an evaluation of it.
- **10:** Concise — ~300–500 words per paper, ~1–3 number-bearing
  bullets — with evaluation throughout: what is surprising, what is
  load-bearing, what would change the conclusion. No sentence that
  only restates the abstract or repeats a finding in more words.

### Open-ended questions

- What number in this edition most needs a baseline the paper did not
  give, and what would you compare it against?
- Which paper's mechanism is still unclear after reading its section,
  and what is missing?

## Relations perspective

### Graded questions

**R1. Relations name specific prior papers Brandon has read, with the
actual connection — and link to them.**
- **0:** Relations are keyword overlap ("related to attention") or name
  no prior paper at all.
- **5:** Some relations name real papers, but the connection is generic
  ("builds on prior work") or the named paper is not one Brandon has
  read, or the relation is named but not linked.
- **10:** Every relation names a specific paper (with arXiv ID where
  it is one Brandon has read — e.g. "Yesterday's Latent Lattice
  (2611.21608)") and states the actual connection: what it shares,
  what it changes, what it implies for the earlier paper — and links
  to it: a clickable link to the past briefing where the paper was
  summarized and/or to the arXiv page.

**R2. The edition is threaded, not a list.**
- **0:** Papers are unrelated entries; no scope-note synthesis, no
  cross-paper connections.
- **5:** The scope note names a theme, but the papers do not connect to
  each other in their relations sections.
- **10:** The scope note states the day's spines (thematic threads)
  and the papers connect across them — a paper's relations section
  references another paper in the same edition where the connection
  is real.

### Open-ended questions

- Which prior paper that Brandon has read should have been related to
  one in this edition but was not?
- Is there a thread across today's papers the scope note missed?

## Insights perspective

### Graded questions

**I1. Insights go beyond the abstract.**
- **0:** "Insights" restate the abstract or repeat a finding bullet in
  different words.
- **5:** One genuine insight per edition, the rest restatements.
- **10:** Every paper has at least one insight that is not in the paper:
  an implication, a suspicion, a next experiment, a reframe — stated
  as the author's own judgment, not the paper's claims.

**I2. Insights are specific and falsifiable, not generic.**
- **0:** Generic praise or generic caution ("promising direction",
  "more work is needed").
- **5:** Specific claims, but hedged to meaninglessness.
- **10:** Specific, checkable claims ("any future linear-attention
  proposal needs a DRAM-traffic budget in its abstract, not just a
  FLOP count"; "if the gap-closing is about the self-supervised
  objective, LARA++-style methods may be viable for pretraining but
  not for supervised fine-tuning").

### Open-ended questions

- What is the most interesting implication of today's must-read that
  the edition did not draw out?
- What claim in this edition do you most suspect, and what would
  settle it?

## Honesty perspective

### Graded questions

**H1. Limitations are honest and specific.**
- **0:** No limitations, or boilerplate ("limited evaluation").
- **5:** Limitations named, but vague or copied from the paper's own
  limitations section without evaluation.
- **10:** Limitations are specific and quantified: what was not tested,
  where the numbers stop (context lengths, model scales, tasks),
  uneven tuning, single-config results presented as general ("the
  '99%' is one config: 82.1/82.9 on DeiT-B/384").

**H2. Uncertainty is stated, not smoothed over.**
- **0:** Headline numbers presented without the caveats that qualify
  them; irreconcilable figures left unflagged.
- **5:** Some caveats present, but a headline number is overstated
  somewhere.
- **10:** Every headline number carries its qualifier; figures that
  cannot be reconciled from the text are flagged as such ("treat the
  latency claims as indicative, not verified").

### Open-ended questions

- Where is this edition most likely overstating a paper's claims?
- What did the paper's authors claim that the edition should have
  challenged but did not?

## Presentation perspective

### Graded questions

**P1. All five subsections present in every paper, in order.**
- **0:** A paper is missing a subsection, or subsections are out of
  order or mislabeled.
- **5:** All five present, but one is a stub (a sentence where the
  section needs a paragraph).
- **10:** All five subsections present in every paper — Key findings,
  How it works, How it relates to other work, Insights beyond the
  paper, Honest limitations — each substantive.

**P2. Scope note orients the day.**
- **0:** No scope note, or a scope note that only states the window.
- **5:** Scope note states window and verification, but no synthesis
  and no cut list.
- **10:** Scope note states the window, verification, dedupe (with
  named exclusions), the day's spines, the must-read with its
  justification, and the cut list with one-line reasons.

**P3. Concision — the edition reads as a morning briefing, not a report.**
- **0:** ~1,300+ words per paper; sections padded with restatement of
  the abstract or repetition of findings in more words. Too verbose
  for a briefing.
- **5:** Readable, but padded in places — a section that could lose a
  paragraph without losing signal, or a paper that runs long without
  adding evaluation.
- **10:** ~300–500 words per paper; every sentence carries signal —
  a number with a baseline, a mechanism step, a connection, an
  insight, a limitation. Nothing restated from the abstract, nothing
  repeated in more words.

### Open-ended questions

- What would make this edition easier to skim on a walk — what is
  buried that should be surfaced?

## Anti-patterns (judges: look for these actively)

- Abstract restated as insights, findings, or limitations.
- Keyword-overlap relations (no named paper, no actual connection).
- Relations named but not linked (no clickable link to the past
  briefing or the arXiv page).
- Numbers without baselines; headline percentages that appear only in
  the abstract.
- Must-read chosen by topic fit rather than consequence.
- A consequential paper silently absent (not selected, not in the cut
  list).
- Scope note that states the window but synthesizes nothing.
- Verbosity as depth — long sections that restate the abstract or
  repeat findings in more words.

## Version

v0.3 (Nov 25, 2026 — deployed, Director-verified). Change log:
v0.2 reviewed through `rubricReview` (round-1 0.49, converged 1.0;
record: `~/workspace/rubric-validation/VALIDATION.md` and the
briefing-review run in
`~/workspace/rubric-validation/state/briefing-review/`). v0.3
recalibrated from Brandon's blind verdicts, Nov 24, 2026 (trial wins
3 of 3; concise preferred, verbose rejected):
- Reference standard flipped: Nov 20–22 trial editions pass, Nov 18–22
  cron editions fail on verbosity; "What 'good' means" and Calibration
  rewritten to the concise standard.
- D3's 10-anchor: "~1,400 words per paper, ~5 number-bearing bullets"
  replaced with the concise band (~300–500 wpp, ~1–3 nbpp); 0-anchor
  now also fails verbosity without added evaluation.
- New graded question P3 (concision); 15 graded questions, not 14.
- R1's 10-anchor now requires clickable links to the past briefing
  and/or the arXiv page (Brandon's Nov 24 finding).
- Anti-patterns gained "verbosity as depth" and "relations named but
  not linked".
- Recorded rubric score: the stem-presence mean (v0 keyword score) is
  retired as the gate's rubric leg; the replacement is the deterministic
  concision score (length + number density + coverage, mean, threshold
  0.8) computed from the calibration metrics the trial runner already
  produces. Canonical implementation: `workflows/library/concision.ts`
  (`concisionScore`, threshold 0.8); the trial runner's copy is a port
  of it, and the two agree exactly on all six Nov 20–22 editions
  (trials 1.00 pass, crons 0.58 fail), pinned by
  `tests/test-bra111-concision.ts` (run.sh section `bra111-concision`).
  The runner's calibration reference line is updated to the
  new standard at deploy time. Applies to mornings after deployment,
  never retroactively.
