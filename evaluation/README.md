# COURSE evaluation

<!-- A template from bedel (evaluation/): copy this folder into a private
repository named `evaluation` in the course's organization, and replace COURSE. -->

Private to the teaching staff. bedel's **Evaluate** page (on the course page, as a
teacher) reads and writes everything here; you rarely need to edit it by hand.

```
statements/                       the statements as given to students
base/                             the code handed out (base/<project>: the project's
                                  starting code; base/<assignment>: that part's handouts)
handout/<zip>/                    every code zip handed out on the course's site, unpacked as is
reference/                        solutions an AI wrote, one folder each (optional)
claims/<project>.json             who is grading which group, for every part of a project
<assignment>/
  checklist.json                  what the statement asks, item by item
  tags.json                       the staff's shared deduction tags
  review.json                     consistency flags and how each was resolved
  groups/<group>.json             one group: Claude's findings, the staff's evaluation
```

## checklist.json

```json
{
  "assignment": "project1_part2",
  "title": "…",
  "statement": "statements/project1-part2.pdf",
  "items": [
    { "id": "p2-etag", "kind": "implemented",
      "text": "Concurrent bids fixed with optimistic concurrency control (ETags)…",
      "statement": { "page": 7, "quote": "fix it using optimistic concurrency control (ETags)" } }
  ]
}
```

`kind` is `implemented` (task 1: is it in the code?), `evaluated` (task 2: is there
code behind the experiment the report claims?) or `report` (a section the report
must have; only staff judge these). An item with `optional` (saying why) is something the statement describes
rather than asks for: staff see it, students aren't asked, and it costs nothing
when missing. An item with `variant` only applies to groups
given that variant of the statement (`variants` names its PDF).

`evidence` says what proves the item, and so what the Evaluate page shows on its card:

| evidence  | shown                                                          |
|-----------|----------------------------------------------------------------|
| `code`    | Claude's code pointers, as a diff against what the group started from |
| `config`  | the same, for Terraform and settings                           |
| `results` | the report's words, then their raw results files, then scripts |
| `report`  | the report's words only                                        |
| `check`   | worked out by the page from the repository; students aren't asked. `check.type` is one of `unchanged` (`paths`: files they shouldn't change), `pages` (`max`: the report's page limit), `commit_point` (the commit the report names exists), or a course's own: `endpoints` (`root`, `prefix`) checks Azure Functions routes and shows how to add one (an entry in `CHECK_TYPES`, web/js/evaluate.js). No item has to use any |

`base` is what the group started from, in order: `{"path": "base/…"}` is a folder
here (the handouts), `{"part": "project1_part1"}` the group's own graded commit of
that part. A file is compared with the first source that has it; one none has is
new. So code handed out is never mistaken for code the group wrote.

Nothing handed out is an item: deploying a provided solution or running a lab's
scripts writes no code. Those are listed in `dropped`, with why.

`notes` are fields for the staff that aren't scored (from the staff's own grading
guide, not the statement): kept in the group's `staff.comments` under their id.

Every item comes from the statement, with the page and the words it comes from.
Nothing is added that the statement does not ask.

## groups/&lt;group&gt;.json

```json
{
  "group": "g07_79869_79871",
  "repo": "g07_79869_79871-project1_part2",
  "commit": "<sha>",
  "commit_date": "2026-10-15T21:03:11Z",
  "commit_rule": "last commit on the default branch before the hard deadline",
  "report": { "path": "report-project1-part2.pdf", "commit_point": "1cc33da", "commit_point_found": true },

  "ai": {
    "by": "claude-opus-5-5", "at": "2026-11-29T18:00:00Z",
    "items": {
      "<item id>": {
        "status": "done | partial | missing | unclear | n/a",
        "confidence": "high | medium | low",
        "summary": "one or two sentences",
        "code":   [ { "path": "src/…/BidOps.java", "start": 40, "end": 72, "note": "retry on 412" } ],
        "report": [ { "page": 2, "quote": "a few words from the report", "note": "Figure 3" } ],
        "results": [ { "path": "tests/run-1.json", "note": "raw load-test output behind Table 2" } ],
        "omission": { "reasonable": false, "why": "…" }
      }
    },
    "unclaimed": [ { "path": "…", "start": 1, "end": 30, "note": "experiment code the report never mentions" } ],
    "notes": [ "one thing the grader should check, in a sentence", "…" ],
    "usage": {
      "summary": "one sentence: how much of this part AI wrote, overall",
      "declared": { "page": 9, "quote": "what the report says about their AI use" },
      "implementation": {
        "level": "heavy | moderate | low | none | unclear",
        "confidence": "high | medium | low",
        "summary": "one short sentence: what they did, shown first",
        "reasons": [ "one finding per bullet, short" ],
        "ask": "the question to ask the group that would settle it",
        "signs": [ { "path": "…", "start": 1, "end": 9, "note": "…" }, { "page": 3, "quote": "…", "note": "…" }, { "commit": "<sha>", "note": "…" } ]
      },
      "evaluation": { "…": "the same, for the experiments and their scripts" },
      "report":     { "…": "the same, for the report's text" },
      "peers": {
        "level": "copied | close | some | typical | unclear",
        "reasons": [ "where it ranks for closeness, and to whom" ],
        "ask": "…",
        "alike": { "<group>": { "why": "what is alike: where, and how word for word",
                                "repo": "", "commit": "",
                                "matches": [ { "path": "", "start": 0, "end": 0, "tokens": 0,
                                               "other": { "path": "", "start": 0, "end": 0 } } ] } },
        "signs": [ { "path": "…", "start": 1, "end": 9, "note": "…",
                     "other": { "group": "…", "repo": "…", "commit": "<sha>", "path": "…", "start": 1, "end": 9 } } ]
      }
    }
  },

  "staff": {
    "items":    { "<item id>": { "ai": "agree | disagree", "verdict": "met | partial | not_met", "note": "", "by": "", "at": "" } },
    "tags":     [ { "tag": "<tag id>", "item": "<item id or empty>", "note": "", "by": "", "at": "" } ],
    "comments": { "overall": "", "<item id>": "" },
    "grade": null,
    "report_read_by": [ "<login>" ],
    "ai_seen": { "<login>": { "at": "", "judged": 12, "of": 14 } }
  }
}
```

Rules for `ai`:

- **No pointer, no tick.** `done` and `partial` always carry pointers of the
  item's `evidence`: `code` / `config` a `code` pointer to lines the group wrote or
  changed (never handed-out lines alone), `results` a `report` quote and, where
  they exist, `results` files, `report` a `report` quote. `check` items get no `ai`. Without one the item is
  `missing` or `unclear`.
- Line numbers are at `commit`, so every pointer is a permalink that never drifts.
- `omission` only on `evaluated` items that are `missing` or `partial`: is it
  reasonable that there is no code (a one-off manual step leaves none; a latency
  curve with no load generator anywhere does not)?
- `report` quotes are a few words, enough to find the place on the page.
- `n/a` only for an item whose `variant` the group was not given.
- `usage` is Claude's opinion of how much of the part AI wrote, for its
  implementation, evaluation and report apart. `declared` is null when the report
  says nothing about AI. Every level but `unclear` carries `signs`; `reasons` are
  short bullets, one finding each. Each aspect's `summary` says in one short
  sentence what they did ("Wrote it themselves, with the debugging left in."); the
  page shows it, and the reasons and signs only on "Show details".
- `usage.peers` is how close the part's code is to other groups', written by
  bedel's `scripts/compare_groups.py` (JPlag over every group's code, handouts
  removed: every part's handout so far and every zip in handout/ (exactly what
  the course's site has, so unreleased staff code excuses nothing); a
  part counts only the files it added or changed). Groups are ranked
  by their average similarity with their 3 nearest groups: the top 10% are
  `close`, the next 15% `some`. Each sign is their lines beside the other
  group's; `alike` says, for each group named, what is alike (shown on hovering
  its name) and every matching stretch, longest first (shown side by side on
  clicking it). Students using AI converge on the same code, but so does code the
  statement dictates: it is something to ask about, not a finding. Two things
  change that. Most comments in the alike code at the same places as the other
  side's make it `close` whatever the rank. Text another group (or an AI
  solution) has too makes it `copied`: comments of six words or more and report
  sentences of eight or more, word for word (or two reworded with one group), in
  no course material (base/, handout/, the statements, the course's PDFs in
  groups' repositories), however
  many groups have them. Shorter phrases in common are told after the rest
  ("Worded alike:"), as a sign of AI use. A report sentence's sign has `page`
  and `quote`, and `said` for the other report
  (`{ "group", "repo", "commit", "path", "page", "quote" }`). How alike a
  stretch is counts tokens, with names matched up (a variable renamed is still
  the same code), and takes in the comments and javadoc just above it.
  Stretches with no token the same (alike only in shape) are left out.
- `usage.reference` is the same against the AI-written solutions in
  `reference/` (see its README), each group ranked by its similarity with the
  nearest one. Their files are in this repository, so `alike` points there.
- `notes` are short points for the grader, most important first: what to check,
  where the report and the code disagree. Not how the findings were made.

The page hides all of `ai` from each teacher until they ask for it, at the end of
the group; `staff.ai_seen` records when they did, and after judging how many items.

What the students say they did is not stored here: the page reads it live from the
"What we did" issue in their repository.

## tags.json

```json
{ "tags": [ { "id": "t-no-429", "text": "429s not measured", "points": -0.5,
              "items": ["p2-eval-session-strong"], "by": "", "at": "" } ] }
```

A tag is a deduction (or bonus) the staff define once and reuse, so the same
mistake costs the same everywhere. `items` links it to checklist items, which is
what lets the consistency check find groups with the same problem and no tag.

## review.json

```json
{ "flags": [ { "id": "…", "kind": "missed-tag | item-mismatch | statement",
               "message": "…", "groups": ["g07_…"], "tag": "", "item": "",
               "evidence": [ { "group": "", "path": "", "start": 0, "end": 0, "page": 0, "note": "" } ],
               "resolution": { "status": "applies | not-applies", "why": "", "by": "", "at": "" } } ] }
```

Flags that the page can compute from the data alone (an item judged differently
across groups, a tag's item missing elsewhere without the tag) are computed live
and not stored. Flags that need reading, a tag's problem looked for in other
groups' code and reports, or a deduction checked against what the statement
actually asks (`statement`), are written here by Claude, see [AI.md](AI.md).
