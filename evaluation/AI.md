# What Claude does here, and how

Claude never grades. It fills in findings for the staff to check (tasks 1 and 2),
and after the staff have evaluated, points at where they may have been
inconsistent (task 3). Run each from a Claude Code session in a clone of this
repository; the format is in [README.md](README.md).

## Findings for one group and part (tasks 1 and 2)

1. **The commit.** The last commit on the repository's default branch before the
   assignment's hard deadline (`assignments/<name>.json` in the registration repo):
   `gh api "repos/<org>/<repo>/commits?until=<hard_deadline>&per_page=1"`.
   Clone the repository into a scratch directory and check out that commit.
2. **The report.** The PDF for this part at that commit. Read it whole. Record its
   path, and the commit point it states, and whether that commit exists in the repo.
3. **What they started from.** The checklist's `base`, in order (handouts in
   `base/`, then the group's own earlier part). Diff the repository against it
   first; only what differs is the group's work.
4. **Each `code` or `config` item.** Find the code. Record file and line range at the
   commit, and a short note on what those lines do. Code handed out to the
   students (the checklist's `base`) is not theirs: diff against it, and point at
   what they wrote or changed. Handed-out code alone is never `done`. Work out the status from the
   code, not the report: the report says what they meant to do.
5. **Each `results` item.** Find what the report claims (page, a few words), then
   the code behind it: load-test scripts, test programs, scripts that process
   results, raw results (raw output files go in `results`). `done` needs both. If there is no code, say whether that
   is reasonable (`omission`).
6. **Experiment code the report never mentions** goes in `unclaimed`.
7. **`report` items get only where to look**: `report` pointers (page and a few
   words, e.g. the section's heading) to where the report does it, no `status`, so
   the page can show those pages inline; the staff judge them. Nothing at all if
   the report doesn't do it. **`check` items are left out**: the page works them out.
8. **Their use of AI** (`usage`), after the rest. See below.
9. Write `<assignment>/groups/<group>.json` with the header fields and `ai`. Never
   touch `staff`. If the file exists, replace only `ai` and the header.

Be strict: a false `done` costs more than a false `missing`, because the staff skip
what is ticked, while students correct what is wrongly missing. Use `unclear` with
a note when you can't tell. Copy nothing long from the report.

### Their use of AI

An opinion, for the staff to weigh, on how much of the part AI wrote: the
implementation, the evaluation (experiments, scripts, results) and the report,
each on its own. Grade nothing on it; it is there so a teacher knows what to ask.
Don't be soft: this is student work done in a few weeks, and what a student's
own work looks like is known. Say what the signs point to, with a level, and
let the teacher's question settle it.

**What student work looks like.** Rough edges: typos, inconsistent naming and
formatting, a number that doesn't quite match between two tables, a section
thinner than the others, comments only where something was hard, English with
traces of the students' first language (for Portuguese speakers: "actual"
for current, "eventually" for possibly, "realize" for carry out). In a
non-native group these traces count in their favour. Their absence is a sign: **a report or code base with no inconsistencies
at all is not normal for students**, and points to AI.

**Strong signs** (each worth a reason; two of different kinds make `heavy`):
- **Claims their own repository can't back**: numbers no script or output
  produced, a configuration they don't have, a method that doesn't exist,
  handed-out work described as theirs. Check every number you can.
- **Dense prose.** Many claims and technical terms per sentence, noun-heavy
  ("the elimination of database saturation"), sentences ending in "…, ensuring
  X" / "…, highlighting Y" (models write these 2–5× more than people), every
  paragraph the same shape. Density is hard to produce by hand and is a
  strong sign; polish alone (correct grammar, smooth flow) is weak, since they
  may have edited their own draft.
- **A jump in quality** against the same group's other writing: their earlier
  parts, the README, commit messages, code comments, or between sections or
  members. Compare; don't judge one text alone.
- **Chat leftovers**: "Here is the updated…", comments addressed to a reader,
  options offered in a comment ("use a marker or a transaction"), markdown
  fences, placeholders never filled in.
- **APIs, settings or files that don't exist**, which they'd have hit if they
  had run it.
- **Documentation on most of what they wrote.** Students almost never document
  their own code outside a job: a doc comment (javadoc, JSDoc) on most or all
  of the methods new in a part, or one on trivial methods, is a strong sign on
  its own. Count it against what they wrote in the part, not the handout
  ("javadoc on 9 of 11 new methods"); a few on the hardest methods is normal.
- **Comments at the same places as another group's or an AI solution's**, in
  other words: a generator comments the same spots (the catch that ignores a
  cache error, the method that refreshes a list), people don't. bedel's
  `compare_groups.py` counts them in the alike code and puts the finding in
  `usage.peers` / `usage.reference` (a reason starting "With <group>, N of
  their M comments…"). Read those stretches side by side; if most of their
  comments sit where the other side's do, it is a strong sign for both groups.
  Text another group has too is not a sign but copying: comments (six words or
  more, anywhere in what they wrote) and report sentences (eight words or more)
  the same word for word, or two reworded (most of the rarer words the same) with
  one group, in no course material (base/, handout/, the statements, the
  course's PDFs in groups' repositories), however many groups have them: a phrase in many groups is as bad.
  `compare_groups.py` makes it level `copied` with a reason starting "Copied:".
  Say so plainly in the verdict (implementation for comments, report for
  sentences) and name the other groups. Copying goes both ways: what two groups
  share says nothing of who wrote it first, so write "shared with g05", never
  "copied from g05" or "took it from g05"; the other group's file says the same. A shorter phrase in common, or one
  reworded piece, is how an AI tool words things: a reason starting "Worded
  alike:", a sign of AI use, not of copying.
- **Finished code arriving at once**: a whole part in one commit with no fix
  after it, or a block pasted in another indentation style.

**Medium signs:**
- **Many comments.** Students rarely comment much; a comment on most blocks or
  comments narrating what the next line does are not normal for them
  (programmers with an assistant write about twice as many comments). Doc
  comments on most methods are the strong sign above.
- **Helper scripts with tutorial headers** (PROBLEM / HOW TO USE / NOTES),
  usage banners, options nobody needs.
- **Idioms or library features past the course**, with no sign they understood them.
- **LLM vocabulary in a cluster** (delve, crucial, notably, comprehensive,
  leverage, seamless, robust, "plays a key role", "valuable insights"):
  count them; one word means nothing.
- **Formulaic shape**: "not only… but also", lists of three, bolded inline
  headings, a conclusion that restates every section.
- **Characters nobody types**, outside equations, in any tool, LaTeX too:
  ×, ≈, →, ⇒, −, ≤, ≥, ∼, …, —, and the Unicode hyphens ‐ and ‑. People who
  write their own report put "2x", "about", "to" and "-"; chat models put
  these. In LaTeX a Unicode one pasted in the text and an inline `$\times$`
  mid-sentence both count; only a real equation or a table doesn't. Run
  bedel's `scripts/report_chars.py` on the report: it tells these apart by
  font and gives the count per page.
  - Medium: well above the class (run it over every report first and note
    the median here: in one course it was about 1 per page, and the reports
    that stood out had 4 to 14), or several kinds together (×, −, —, ≈, → and
    ≤ in Word prose), or any ‐ or ‑ (no editor makes them).
  - Medium: a report made by a Python library such as ReportLab: a script
    wrote it.
  - Not counted: curly quotes and en dashes (Word, Docs and LaTeX's `` '' and
    -- all make them) and list bullets.

**Not evidence:** detector scores (they flag non-native writers far more often);
fluent English alone; code that follows the handout closely; a design several
groups share when it came from the course (lectures, Discord, handouts); many
small commits (agents make those too; what counts is debugging: fixes, reverts,
half-working states).

**Writing it:**
- `declared` first: quote what the report says about its AI use. An honest
  declaration is not a mark against them.
- Levels: `heavy` (strong signs of two kinds, or many medium ones), `moderate`
  (one strong sign, or several medium), `low` (rough edges, debugging, nothing
  more than a medium sign), `none` (rare: plenty of their own rough work and no
  sign at all), `unclear` (only when there is genuinely nothing to judge).
- `summary`, for each aspect, is one short sentence on what they did, in plain
  words ("Wrote it themselves; their debugging is still in the tree.", "The
  report reads as generated from their result files."). The page shows it
  first and the reasons only on asking.
- `reasons` are short bullets, one finding each, strongest first, with counts
  ("comments on 41 of 60 methods", "9 '…, ensuring' clauses in 3 pages").
  Say which strong signs you looked for and didn't find.
- `ask` is the question that would settle it: ask them to explain or change a
  block they'd have to have written, or where a number came from.
- `signs` point at every reason you can point at.

Sources: Wikipedia, "Signs of AI writing"; arXiv 2410.16107 (LLM grammar),
2406.07016 (excess words), 2501.15654 (who spots AI text), 2304.02819 (detectors
and non-native writers), 2404.02806 (comments with an assistant), 2406.10279
(hallucinated packages), 2311.16292 (instructors and detectors on student code).

## Consistency, after the staff have evaluated (task 3)

The page already shows the mechanical checks. This adds the ones that need reading.

1. **Each tag, everywhere.** For each tag in `tags.json` and each group without it,
   look for the same problem in that group's code and report. Write a `missed-tag`
   flag with evidence for every group where it seems to apply.
2. **The statement.** For each tag, and each staff comment that takes points away,
   check what the statement actually asks (`checklist.json` and the PDF). Write a
   `statement` flag when the statement does not ask it, or asks it ambiguously,
   quoting the statement's words.
3. Never invent criteria, and never resolve a flag: only the staff do that.
   Keep the resolutions already in `review.json`; never raise a flag again that the
   staff resolved, unless the evidence changed.
