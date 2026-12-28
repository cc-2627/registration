// The staff's evaluation repository: reading and writing it, and the checks that
// look for inconsistencies across groups. No page code here, so the checks run
// under node too (scripts/test_evaldata.mjs).
//
// The format is described in the evaluation repo's README.md. In short, per
// assignment: checklist.json (what the statement asks), tags.json (the staff's
// shared deductions), review.json (consistency flags and their resolutions), and
// groups/<group>.json (Claude's findings under "ai", the staff's under "staff").

export const EVAL_REPO = "evaluation";
export const LABEL = "what-we-did";   // scripts/eval_form.py's LABEL

// Claude's statuses and the staff's verdicts, in the order the page offers them.
// `verdict` is the verdict that agrees with the status; none for unclear or n/a.
export const STATUS = {
  done: { label: "Done", mark: "✓", kind: "ok", verdict: "met" },
  partial: { label: "Partly", mark: "½", kind: "warn", verdict: "partial" },
  missing: { label: "Missing", mark: "✗", kind: "bad", verdict: "not_met" },
  unclear: { label: "Unclear", mark: "?", kind: "warn" },
  "n/a": { label: "Not applicable", mark: "–", kind: "" },
};
export const VERDICT = {
  met: { label: "Met", kind: "ok" },
  partial: { label: "Partly met", kind: "warn" },
  not_met: { label: "Not met", kind: "bad" },
};
// Whether the staff's verdict agrees with Claude's finding: true, false, or null
// (no verdict yet, no finding, or a finding with no verdict of its own).
export function agrees(g, id) {
  const v = g.data.staff?.items?.[id]?.verdict, s = STATUS[g.data.ai?.items?.[id]?.status]?.verdict;
  return v && s ? v === s : null;
}
// Claude's opinion of how much of a part AI wrote (`ai.usage`), per aspect, in
// the order the page shows them, each with its levels. A new aspect or level is
// one entry here. A level with `signs: false` needs no evidence behind it.
export const USAGE = {
  heavy: { label: "Heavy AI use", kind: "bad" },
  moderate: { label: "Moderate AI use", kind: "warn" },
  low: { label: "Low AI use", kind: "ok" },
  none: { label: "No AI use", kind: "ok" },
  unclear: { label: "Can't tell", kind: "", signs: false },
};
// How close their code is to other groups', or to AI-written solutions
// (scripts/compare_groups.py), against the class: AI help makes different groups
// converge, so closeness is a hint, not a finding. Comments or report sentences
// another group has too, word for word or reworded, in no course material, are: copied.
export const PEERS = {
  copied: { label: "Copied", kind: "bad" },
  close: { label: "Unusually close", kind: "bad" },
  some: { label: "Somewhat close", kind: "warn" },
  typical: { label: "Like most groups", kind: "ok", signs: false },
  unclear: { label: "Can't tell", kind: "", signs: false },
};
export const USAGE_ASPECTS = [
  { id: "implementation", label: "Implementation", levels: USAGE },
  { id: "evaluation", label: "Evaluation", levels: USAGE },
  { id: "report", label: "Report", levels: USAGE },
  { id: "markdown", label: "Markdown files", levels: USAGE },
  { id: "peers", label: "Compared with other groups", levels: PEERS },
  { id: "reference", label: "Compared with AI solutions", levels: PEERS },
];
export const SHORTFALL = new Set(["partial", "not_met"]);        // a verdict that costs something
export const AI_SHORTFALL = new Set(["partial", "missing"]);     // a finding that would

// ---------- files ----------
// `io` is {get(path) -> {data, sha} | null, put(path, data, sha, message) -> sha}.
// The page gives one that talks to GitHub; tests give one over a Map.

// One listing of the repository (its tree: every file's blob sha) per refresh(),
// and a file's contents fetched only when its sha is new: `kept(key, make)` keeps
// blobs across visits (store.js); without it they are kept until the page closes.
export function githubIO(gh, token, org, repo = EVAL_REPO, kept = (key, make) => make()) {
  const dec = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
  const enc = (text) => {
    const bytes = new TextEncoder().encode(text);
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  let tree = null;   // Promise of {path: sha}
  const files = () => tree ||= gh(token, "GET", `/repos/${org}/${repo}/git/trees/HEAD?recursive=1`)
    .then((t) => new Map(t.tree.filter((x) => x.type === "blob").map((x) => [x.path, x.sha])),
      (e) => { tree = null; if (e.status === 404 || e.status === 409) return new Map(); throw e; });   // 409: no commit yet
  const blobs = new Map();
  const blob = (sha) => {
    if (!blobs.has(sha)) blobs.set(sha, kept(`blob:${org}/${repo}:${sha}`,
      () => gh(token, "GET", `/repos/${org}/${repo}/git/blobs/${sha}`).then((b) => dec(b.content))));
    return blobs.get(sha);
  };
  return {
    // Forget the listing, so the next call sees what others committed since.
    refresh() { tree = null; },
    async list(path) {
      const pre = path ? path.replace(/\/?$/, "/") : "", out = new Map();
      for (const p of (await files()).keys()) {
        if (!p.startsWith(pre)) continue;
        const [name, ...more] = p.slice(pre.length).split("/");
        out.set(name, { name, path: pre + name, type: more.length ? "dir" : "file", sha: more.length ? null : (await files()).get(p) });
      }
      return [...out.values()];
    },
    async get(path) {
      const sha = (await files()).get(path);
      return sha ? { data: JSON.parse(await blob(sha)), sha } : null;
    },
    async put(path, data, sha, message) {
      try {
        const r = await gh(token, "PUT", `/repos/${org}/${repo}/contents/${path}`, {
          message, content: enc(JSON.stringify(data, null, 1) + "\n"), ...(sha ? { sha } : {}),
        });
        (await files()).set(path, r.content.sha);
        return r.content.sha;
      } catch (e) {
        if (e.status === 409 || e.status === 422) tree = null;   // someone else changed it: list again
        throw e;
      }
    },
  };
}

// Everything the page shows for one assignment.
// onStart(a) runs once the checklist is in, before any group; onGroup(a, group)
// as each group's file arrives, so a page can show groups while the rest load.
// An assignment may be only answer sheets or keys (a test read by the akindi scripts):
// then it has no checklist and only the tabs about sheets show.
export async function loadAssignment(io, name, { onStart, onGroup } = {}) {
  const [checklist, tags, review, claims, listing, undelivered, sheets, sheetReview, sheetFiles, keys, keyReview, assumptions, assumptionReview] = await Promise.all([
    io.get(`${name}/checklist.json`), io.get(`${name}/tags.json`), io.get(`${name}/review.json`), io.get(claimsPath(name)),
    io.list(`${name}/groups`), io.get(`${name}/undelivered.json`),
    io.get(`${name}/${SHEETS}/sheets.json`), io.get(`${name}/${SHEETS}/review.json`), io.list(`${name}/${SHEETS}`),
    io.get(`${name}/${KEYS}/keys.json`), io.get(`${name}/${KEYS}/review.json`),
    io.get(`${name}/${ASSUMPTIONS}/assumptions.json`), io.get(`${name}/${ASSUMPTIONS}/review.json`),
  ]);
  if (!checklist && !sheets && !keys) throw new Error(`There is no ${name}/checklist.json in the evaluation repository.`);
  const files = listing.filter((f) => f.type === "file" && f.name.endsWith(".json"));
  const a = {
    name, checklist: checklist?.data || null,
    // Answer sheets: what was read (sheets.json), what graders changed and
    // confirmed (review.json), and each page image's blob sha, to fetch it.
    sheets: sheets?.data || null,
    // A test's answer keys per group: proposed (keys.json) and what the staff settled.
    keys: keys?.data || null,
    keyReview: keyReview || { data: { groups: {} }, sha: null },
    // What was assumed along the way, and what the staff answered to each.
    assumptions: assumptions?.data || null,
    assumptionReview: assumptionReview || { data: { items: {} }, sha: null },
    sheetReview: sheetReview || { data: { sheets: {} }, sha: null },
    sheetImages: Object.fromEntries(sheetFiles.filter((f) => f.sha).map((f) => [f.name, f.sha])),
    tags: tags || { data: { tags: [] }, sha: null },
    review: review || { data: { flags: [], resolutions: {} }, sha: null },
    claims: claims || { data: { claims: {} }, sha: null },
    groups: {},   // {group: {data, sha}}
    // Groups with no commit before the deadline (scripts/compare_groups.py --write).
    undelivered: undelivered?.data.groups || [],
  };
  onStart?.(a);
  await Promise.all(files.map(async (f) => {
    const g = await io.get(f.path);
    if (!g) return;
    const group = f.name.slice(0, -5);
    a.groups[group] = g;
    await onGroup?.(a, group);
  }));
  return a;
}

export async function listAssignments(io) {
  const dirs = (await io.list("")).filter((f) => f.type === "dir" && f.name !== "statements");
  const out = [];
  for (const d of dirs) if ((await io.list(d.name)).some((f) => ["checklist.json", SHEETS, KEYS].includes(f.name))) out.push(d.name);
  return out.sort();
}

// Who is grading which group: claims/<project>.json, {claims: {group: {by, at}}}.
// One claim covers every part of a project (project1_part1..4 share
// claims/project1.json), so one teacher grades the whole group. Claiming is a
// commit, so everyone sees it on their next load.
export const claimScope = (asg) => asg.replace(/_part\d+$/, "");
const claimsPath = (asg) => `claims/${claimScope(asg)}.json`;
export async function setClaim(io, asg, group, by, message) {
  return updateShared(io, claimsPath(asg), (data) => {
    data.claims ||= {};
    const cur = data.claims[group];
    if (by && cur && cur.by !== by) throw new Error(`${cur.by} claimed ${group} meanwhile.`);
    if (by) data.claims[group] = { by, at: new Date().toISOString() }; else delete data.claims[group];
  }, message, { claims: {} });
}

// ---------- assumptions ----------
// <assignment>/assumptions/: assumptions.json, what was taken for granted and somebody has
// to check, written outside bedel; and review.json, the answers: {items: {id: {answer,
// note, by, at}}}. An answer is a record for whoever acts on it: it changes nothing else.
export const ASSUMPTIONS = "assumptions";
// What can be answered: a new answer is one entry here.
export const ANSWERS = {
  right: { label: "It's right", done: "right", kind: "ok" },
  change: { label: "Change it", done: "to change", kind: "bad", needsNote: true },
};
export const openAssumptions = (list, review) => list.items.filter((i) => !review?.items?.[i.id]);
// The items by who has to check them, in the order they first appear: [[who, items]].
export function assumptionsByWho(list) {
  const by = new Map();
  for (const i of list.items) by.set(i.who, [...(by.get(i.who) || []), i]);
  return [...by];
}
// One item's answer, laid over the freshest review.json. No `by` reopens it.
export async function answerAssumption(io, asg, id, { answer, note }, by, message) {
  if (by && !ANSWERS[answer]) throw new Error("Pick an answer first.");
  if (by && ANSWERS[answer].needsNote && !note?.trim()) throw new Error("Say in the note what it should be instead.");
  return updateShared(io, `${asg}/${ASSUMPTIONS}/review.json`, (data) => {
    data.items ||= {};
    if (by) data.items[id] = { answer, note: note?.trim() || "", by, at: new Date().toISOString() }; else delete data.items[id];
  }, message, { items: {} });
}

// ---------- answer keys ----------
// <assignment>/keys/: keys.json, each group's proposed answer to each question with
// where it comes from, written outside bedel; and review.json, what the staff settled:
// {groups: {group: {q: {key, also, note, by, at}}}}. A question of a group is a "key id",
// "group/q". `key` are the letters to mark, `also` those fine marked or not.
export const KEYS = "keys";
export const keysDir = (asg) => `${asg}/${KEYS}`;
const byNumber = (x, y) => x.localeCompare(y, undefined, { numeric: true });
export const keyParts = (id) => { const [group, q] = id.split("/"); return { group, q }; };
export const keyFlag = (keys, id) => { const { group, q } = keyParts(id), f = keys.flags?.[group]; return f?.questions.includes(q) ? f : null; };
const proposed = (keys, id) => { const { group, q } = keyParts(id); return keys.groups[group][q]; };
const settled = (review, id) => { const { group, q } = keyParts(id); return review?.groups?.[group]?.[q]; };
// Which keys to go through: a new view is one entry here.
export const KEY_VIEWS = {
  check: { label: "To check", has: (keys, id) => proposed(keys, id).confidence === "low" || !!keyFlag(keys, id) },
  medium: { label: "Medium confidence", has: (keys, id) => proposed(keys, id).confidence === "medium" },
  all: { label: "All", has: () => true },
};
// The key ids of a view, question by question: a grader reads each question once.
export function keyIds(keys, view = "all") {
  const groups = Object.keys(keys.groups).sort(byNumber);
  return Object.keys(keys.questions).sort(byNumber).flatMap((q) => groups.filter((g) => keys.groups[g][q]).map((g) => `${g}/${q}`))
    .filter((id) => KEY_VIEWS[view].has(keys, id));
}
// A question's key as it stands: the staff's when they settled it, else the proposed one.
export function keyOf(keys, id, review) {
  const p = proposed(keys, id), s = settled(review, id);
  return { key: s?.key ?? p.key ?? "", also: s?.also ?? p.also ?? "", note: s?.note || "", by: s?.by || "", proposed: { key: p.key || "", also: p.also || "" } };
}
// The next key of the view nobody settled after `from`, then from the start. Null when none is left.
export function nextKey(keys, review, view, from) {
  const ids = keyIds(keys, view), i = ids.indexOf(from) + 1;
  return [...ids.slice(i), ...ids.slice(0, i)].find((id) => !settled(review, id)) || null;
}
// One key's review, laid over the freshest review.json. No `by` reopens it.
export async function confirmKey(io, asg, id, { key, also, note }, by, message) {
  const { group, q } = keyParts(id);
  return updateShared(io, `${keysDir(asg)}/review.json`, (data) => {
    const mine = ((data.groups ||= {})[group] ||= {});
    if (by) mine[q] = { key, also, note, by, at: new Date().toISOString() }; else delete mine[q];
    if (!Object.keys(mine).length) delete data.groups[group];
  }, message, { groups: {} });
}
// The keys with the staff's decisions applied: group, qN, qN_also_accept, and what is still to check.
export function keysCsv(keys, review) {
  const qs = Object.keys(keys.questions).sort(byNumber), left = new Set(keyIds(keys, "check").filter((id) => !settled(review, id)));
  const rows = Object.keys(keys.groups).sort(byNumber).map((g) => {
    const has = qs.filter((q) => keys.groups[g][q]);
    const v = Object.fromEntries(has.map((q) => [q, keyOf(keys, `${g}/${q}`, review)]));
    return [g, ...qs.flatMap((q) => [v[q]?.key || "", v[q]?.also || ""]), has.filter((q) => left.has(`${g}/${q}`)).join(" ")];
  });
  return [["group", ...qs.flatMap((q) => [q, `${q}_also_accept`]), "to_check"], ...rows].map((r) => r.join(",")).join("\n") + "\n";
}

// ---------- answer sheets ----------
// <assignment>/sheets/: sheets.json and a page image per sheet, written by the
// akindi scripts (export.py); review.json, what graders corrected and
// confirmed: {sheets: {id: {answers: {q: letters}, number, by, at}}}, where
// only what differs from the reading is kept.
export const SHEETS = "sheets";
export const sheetsDir = (asg) => `${asg}/${SHEETS}`;
const NUMBER = "number";   // the student number's row, beside the questions

// Whether a number is a student's of the course; true when the export had no roster to check against.
export const inRoster = (sheets, number) => !sheets.roster || sheets.roster.includes(number);

const sheetNumber = (sheets, id, review) => review.sheets?.[id]?.number ?? sheets.sheets[id].number.read;
export const sheetIds = (sheets) => Object.keys(sheets.sheets).sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
// The next sheet nobody confirmed after `from`, so one left for later doesn't keep
// coming back: it returns once the rest are done. Without `from`, picks up after the
// last sheet `by` confirmed. Null when every sheet is confirmed.
export function nextSheet(sheets, review, { from, by } = {}) {
  const ids = sheetIds(sheets), done = review?.sheets || {};
  from ??= ids.filter((id) => done[id] && done[id].by === by).sort((x, y) => (done[x].at || "").localeCompare(done[y].at || "")).pop();
  const i = ids.indexOf(from) + 1;
  return [...ids.slice(i), ...ids.slice(0, i)].find((id) => !done[id]) || null;
}

// What is wrong with a sheet's number given the roster and the other sheets, one entry per check:
// (sheets, id, number, review) => what to tell the grader, or null.
const NUMBER_CHECKS = [
  (sheets, id, number) => inRoster(sheets, number) ? null : `${number || "No number"}: not in the roster`,
  (sheets, id, number, review) => {
    const others = /^\d+$/.test(number) ? sheetIds(sheets).filter((x) => x !== id && sheetNumber(sheets, x, review) === number) : [];
    return others.length ? `${number}: also on ${others.join(", ")}` : null;
  },
];
export const numberProblems = (sheets, id, number, review = {}) => NUMBER_CHECKS.map((c) => c(sheets, id, number, review)).filter(Boolean);

// The sheets against the roster, both ways, with the graders' corrections applied:
//   outside   [{id, number}]    sheets whose number is no student's
//   repeated  [{number, ids}]   numbers on more than one sheet
//   missing   [number]          students with no sheet: absent, or their number was misread
export function crosscheck(sheets, review = {}) {
  const by = new Map();
  for (const id of sheetIds(sheets)) {
    const number = sheetNumber(sheets, id, review);
    by.set(number, [...(by.get(number) || []), id]);
  }
  const found = [...by].map(([number, ids]) => ({ number, ids }));
  return {
    outside: found.filter((x) => !inRoster(sheets, x.number)).flatMap((x) => x.ids.map((id) => ({ id, number: x.number }))),
    repeated: found.filter((x) => /^\d+$/.test(x.number) && x.ids.length > 1),
    missing: (sheets.roster || []).filter((n) => !by.has(n)),
  };
}

// Students with no sheet whose number is one digit away from this one ("?" is an unread digit).
export const nearNumbers = (sheets, number, review = {}) => crosscheck(sheets, review).missing
  .filter((n) => n.length === number.length && [...n].filter((d, i) => d !== number[i]).length === 1);

// The rows of a sheet, doubtful first (in sheet order otherwise), a number with a problem included:
// [{id, read, value, doubts, box, written}], `value` being what the grader set, or the reading;
// `written`: {text, adds, note} of what the student wrote beside the bubbles, if anything.
export function sheetRows(sheets, id, review = {}) {
  const s = sheets.sheets[id], mine = review.sheets?.[id] || {};
  const rows = [
    { id: NUMBER, read: s.number.read, value: mine.number ?? s.number.read, doubts: s.number.doubts, box: sheets.layout.number, number: s.number },
    ...Object.entries(s.answers).map(([q, x]) => ({ id: q, read: x.read, value: mine.answers?.[q] ?? x.read, doubts: x.doubts, box: sheets.layout.rows[q], columns: x.columns, written: x.written })),
  ];
  const doubtful = (r) => r.doubts.length > 0 || (r.id === NUMBER && numberProblems(sheets, id, r.value, review).length > 0);
  return [...rows.filter(doubtful), ...rows.filter((r) => !doubtful(r))];
}

// What a review entry keeps: the values that differ from the reading.
export function sheetCorrections(rows) {
  const answers = {};
  let number;
  for (const r of rows) {
    if (r.value === r.read) continue;
    if (r.id === NUMBER) number = r.value; else answers[r.id] = r.value;
  }
  return { answers, ...(number !== undefined ? { number } : {}) };
}

// One sheet's review, laid over the freshest review.json (others confirm other sheets meanwhile).
export async function confirmSheet(io, asg, id, corrections, by, message) {
  return updateShared(io, `${sheetsDir(asg)}/review.json`, (data) => {
    data.sheets ||= {};
    if (by) data.sheets[id] = { ...corrections, by, at: new Date().toISOString() }; else delete data.sheets[id];
  }, message, { sheets: {} });
}

// Every sheet's final answers, as CSV: sheet, number, q1..qN, confirmed by.
export function sheetsCsv(sheets, review = {}) {
  const ids = sheetIds(sheets);
  const qs = Object.keys(sheets.layout.rows);
  const lines = [["sheet", NUMBER, ...qs, "confirmed_by"]];
  for (const id of ids) {
    const v = Object.fromEntries(sheetRows(sheets, id, review).map((r) => [r.id, r.value]));
    lines.push([id, v[NUMBER], ...qs.map((q) => v[q]), review.sheets?.[id]?.by || ""]);
  }
  return lines.map((l) => l.map((x) => /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x).join(",")).join("\n") + "\n";
}

// ---------- a test's grades: the sheets' answers against each group's keys ----------
// How a question is marked: a new rule is one entry here. `mark` gets the letters the
// student marked and the key's (sets), and gives at most 1; below 0 is a penalty.
const sameSet = (x, y) => x.size === y.size && [...x].every((l) => y.has(l));
const exactMark = (got, key, also) => {
  const less = (s) => new Set([...s].filter((l) => !also.has(l)));
  return (got.size || !key.size) && sameSet(less(got), less(key)) ? 1 : 0;
};
export const MARKING = {
  exact: { label: "Exact match", hint: "A question counts only with exactly the right letters.", mark: exactMark },
  partial: {
    label: "Partial credit", hint: "Each right letter earns its share of the question and each wrong one takes a share away, never below zero.",
    mark: (got, key, also) => {
      if (!key.size) return exactMark(got, key, also);
      const right = [...got].filter((l) => key.has(l)).length, wrong = [...got].filter((l) => !key.has(l) && !also.has(l)).length;
      return Math.max(0, right - wrong) / key.size;
    },
  },
  any: {
    label: "Any right letter", hint: "One right letter earns the whole question, whatever else is marked; only an accepted one, half; only wrong ones take half a question away. E alone (none of the above) counts as blank until someone reads what the student wrote.",
    mark: (got, key, also) => {
      const has = (s) => [...got].some((l) => s.has(l));
      if (!got.size) return key.size ? 0 : 1;
      if (sameSet(got, new Set("E"))) return 0;
      return has(key) ? 1 : has(also) ? 0.5 : -0.5;
    },
  },
};
// The test's own settings (keys.json `grading`): `best` questions count for each student
// (all of them when unset), scaled to `outOf`; `pass` is the lowest passing grade.
export const gradingOf = (keys) => ({ best: Object.keys(keys.questions).length, outOf: 20, pass: 9.5, ...keys.grading });
const groupOfNumber = (keys) => new Map(Object.keys(keys.groups).flatMap((g) => g.split("_").slice(1).map((n) => [n, g])));

// {students: [{id, number, group, marks: {question: mark}, grade, pass, confirmed}], unmatched: [{id, number}]}, in sheet
// order; unmatched are the sheets whose number is in no group, which have no key to go by.
export function testGrades(sheets, keys, sheetReview, keyReview, rule) {
  const { best, outOf, pass } = gradingOf(keys), groups = groupOfNumber(keys), students = [], unmatched = [];
  for (const id of sheetIds(sheets)) {
    const v = Object.fromEntries(sheetRows(sheets, id, sheetReview).map((r) => [r.id, r.value]));
    const number = v[NUMBER], group = groups.get(number);
    if (!group) { unmatched.push({ id, number }); continue; }
    const marks = Object.fromEntries(Object.keys(keys.groups[group]).map((q) => {
      const { key, also } = keyOf(keys, `${group}/${q}`, keyReview);
      return [q, MARKING[rule].mark(new Set(v[q] || ""), new Set(key), new Set(also))];
    }));
    const sum = Object.values(marks).sort((x, y) => y - x).slice(0, best).reduce((x, y) => x + y, 0);
    const grade = Math.max(0, Math.round(sum / best * outOf * 1e6) / 1e6);   // thirds add up to a hair under; penalties stop at 0
    students.push({ id, number, group, marks, grade, pass: grade >= pass, confirmed: !!sheetReview?.sheets?.[id] });
  }
  return { students, unmatched };
}

// The same under every rule: {rule: testGrades(…)}, all with the same students in the same order.
export const gradesByRule = (...test) => Object.fromEntries(Object.keys(MARKING).map((rule) => [rule, testGrades(...test, rule)]));

// What the grades look like together. `bins[n]`: the students whose grade rounds to n.
// Groups count by how many of their members with a sheet pass.
export function gradeSummary({ students }, outOf) {
  const grades = students.map((s) => s.grade).sort((x, y) => x - y), n = grades.length, mid = n >> 1;
  const bins = Array.from({ length: outOf + 1 }, () => []), by = new Map();
  for (const s of students) {
    bins[Math.floor(s.grade + 0.5)].push(s);
    by.set(s.group, [...(by.get(s.group) || []), s.pass]);
  }
  const groups = { all: 0, some: 0, none: 0 };
  for (const p of by.values()) groups[p.every(Boolean) ? "all" : p.some(Boolean) ? "some" : "none"]++;
  const pass = students.filter((s) => s.pass).length;
  return { n, pass, fail: n - pass, mean: n ? grades.reduce((x, y) => x + y, 0) / n : 0, median: n ? (n % 2 ? grades[mid] : (grades[mid - 1] + grades[mid]) / 2) : 0, bins, groups };
}

// How two lists of numbers go together, -1 to 1; null when either never changes.
function correlation(xs, ys) {
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length, mx = mean(xs), my = mean(ys);
  const dot = (a, ma, b, mb) => a.reduce((t, x, i) => t + (x - ma) * (b[i] - mb), 0);
  const spread = Math.sqrt(dot(xs, mx, xs, mx) * dot(ys, my, ys, my));
  return spread > 1e-9 ? dot(xs, mx, ys, my) / spread : null;
}

// What stands out about a question: a new remark is one entry here. The limits are rules of thumb.
export const QUESTION_FLAGS = [
  { label: "separates well", tone: "ok", when: (q) => q.separates !== null && q.separates >= 0.3 },
  { label: "doesn't separate", tone: "bad", when: (q) => q.separates !== null && q.separates < 0.1 },
  { label: "very hard", tone: "warn", when: (q) => q.full < 0.2 },
  { label: "very easy", tone: "warn", when: (q) => q.full > 0.9 },
];

// How each question did, in the test's order: [{id, n, full, mean, separates, flags}]. `full`: the
// share of students with the whole question; `mean`: the average mark; `separates`: how the mark goes
// with the student's marks on all their other questions, the ones outside their best included.
export function questionStats({ students }, keys) {
  return Object.keys(keys.questions).flatMap((id) => {
    const took = students.filter((s) => id in s.marks), n = took.length;
    if (!n) return [];
    const marks = took.map((s) => s.marks[id]);
    const rest = took.map((s) => Object.values(s.marks).reduce((x, y) => x + y, 0) - s.marks[id]);
    const q = { id, n, full: marks.filter((m) => m === 1).length / n, mean: marks.reduce((x, y) => x + y, 0) / n, separates: correlation(marks, rest) };
    return [{ ...q, flags: QUESTION_FLAGS.filter((f) => f.when(q)) }];
  });
}

// Every sheet's grade under each rule: sheet, number, group, one column per rule, confirmed_by.
export function gradesCsv(sheets, keys, sheetReview, keyReview) {
  const by = gradesByRule(sheets, keys, sheetReview, keyReview), rules = Object.keys(by);
  const grade = Object.values(by).map((g) => new Map(g.students.map((s) => [s.id, s])));
  const rows = sheetIds(sheets).map((id) => {
    const s = grade[0].get(id);
    return [id, s ? s.number : sheetNumber(sheets, id, sheetReview), s?.group || "", ...grade.map((g) => g.get(id)?.grade.toFixed(2) ?? ""), sheetReview?.sheets?.[id]?.by || ""];
  });
  return [["sheet", NUMBER, "group", ...rules, "confirmed_by"], ...rows].map((r) => r.join(",")).join("\n") + "\n";
}

export function emptyStaff() {
  return { items: {}, tags: [], comments: {}, grade: null, report_read_by: [], report_notes: {}, ai_seen: {}, dismissed: {} };
}

// Saves one group's staff fields. Someone else may have saved the same group
// meanwhile: the file is read again and only what this page changed (`touched`)
// is laid over it, item by item, so two people working on different items of
// the same group never undo each other.
export async function saveStaff(io, path, local, touched, message) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const fresh = await io.get(path);
    const data = fresh ? fresh.data : local.data;
    const staff = data.staff = { ...emptyStaff(), ...(data.staff || {}) };
    const mine = local.data.staff;
    for (const id of touched.items) {
      if (mine.items[id]) staff.items[id] = mine.items[id]; else delete staff.items[id];
    }
    for (const id of touched.comments) staff.comments[id] = mine.comments[id] || "";
    if (touched.tags) staff.tags = mine.tags;
    if (touched.grade) staff.grade = mine.grade;
    if (touched.notes) staff.report_notes = { ...(staff.report_notes || {}), [touched.notes]: mine.report_notes[touched.notes] || "" };
    staff.report_read_by = [...new Set([...(staff.report_read_by || []), ...(mine.report_read_by || [])])];
    if (touched.aiSeen) staff.ai_seen = { ...(staff.ai_seen || {}), [touched.aiSeen]: mine.ai_seen[touched.aiSeen] };
    for (const k of touched.dismissed || []) {
      staff.dismissed = { ...(staff.dismissed || {}) };
      if (mine.dismissed?.[k]) staff.dismissed[k] = mine.dismissed[k]; else delete staff.dismissed[k];
    }
    try {
      const sha = await io.put(path, data, fresh?.sha, message);
      local.data = data;
      local.sha = sha;
      return;
    } catch (e) {
      if (e.status !== 409 && e.status !== 422) throw e;   // changed under us: read again
    }
  }
  throw new Error("Someone else keeps saving this group at the same time. Reload and try again.");
}

// Same, for the shared files: `change(data)` is applied to the freshest copy.
export async function updateShared(io, path, change, message, fallback) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const fresh = await io.get(path);
    const data = fresh ? fresh.data : structuredClone(fallback);
    change(data);
    try { return { data, sha: await io.put(path, data, fresh?.sha, message) }; }
    catch (e) { if (e.status !== 409 && e.status !== 422) throw e; }
  }
  throw new Error(`${path} keeps changing under this page. Reload and try again.`);
}

// ---------- what the students changed ----------
// A line diff of the code handed out (`a`) against the group's (`b`), as
// [{op: " " | "+" | "-", text, n}] where n is the line number in `b` (or, for a
// removed line, the `b` line it sits before). Common ends are trimmed first, so
// the quadratic part only sees what changed.
export function lineDiff(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf), B = b.slice(pre, b.length - suf);
  const mid = [];
  if (A.length * B.length > 4e6) {   // too big to align: all of it changed
    A.forEach((t) => mid.push(["-", t])); B.forEach((t) => mid.push(["+", t]));
  } else {
    const w = B.length + 1, L = new Uint32Array((A.length + 1) * w);
    for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--)
      L[i * w + j] = A[i] === B[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < A.length || j < B.length) {
      if (i < A.length && j < B.length && A[i] === B[j]) { mid.push([" ", A[i]]); i++; j++; }
      else if (i < A.length && (j === B.length || L[(i + 1) * w + j] >= L[i * w + j + 1])) mid.push(["-", A[i++]]);
      else mid.push(["+", B[j++]]);
    }
  }
  const out = [];
  let n = 1;
  for (const [op, text] of [...a.slice(0, pre).map((t) => [" ", t]), ...mid, ...a.slice(a.length - suf).map((t) => [" ", t])]) {
    out.push({ op, text, n });
    if (op !== "-") n++;
  }
  return out;
}

// ---------- two groups' code, token by token ----------
// Java's and JavaScript's tokens: comments (word by word), strings, names,
// numbers, single characters. `at` is the offset in the text, `line` from 0.
// Keep alike with scripts/compare_groups.py's TOKEN and RESERVED.
const TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`[^`]*`|[A-Za-z_$][\w$]*|\d[\w.]*|\S/g;
const RESERVED = new Set(("abstract assert boolean break byte case catch char class const continue default do double else enum extends final " +
  "finally float for if implements import instanceof int interface long native new package private protected public return short static " +
  "super switch synchronized this throw throws transient try void volatile while var let function async await yield of in typeof delete " +
  "export from null true false undefined").split(" "));
export function tokens(text) {
  const out = [];
  let line = 0, last = 0;
  for (const m of text.matchAll(TOKEN)) {
    for (; last < m.index; last++) if (text[last] === "\n") line++;
    const t = m[0];
    if (t.startsWith("//") || t.startsWith("/*")) {
      for (const w of t.matchAll(/\w+/g)) out.push({ t: w[0], kind: "comment", at: m.index + w.index, line: line + (t.slice(0, w.index).match(/\n/g) || []).length });
    } else out.push({ t, kind: /^[A-Za-z_$]/.test(t) && !RESERVED.has(t) ? "name" : "other", at: m.index, line });
  }
  return out;
}
// Two stretches of code token by token, as JPlag sees them: names may differ.
// Aligned on their shape (every name the same), then each aligned token is
// `same`, or `renamed` when its two names go together throughout (listKey
// always where the other has key), or left unmarked. Returns the tokens of
// each side with `mark` (and `with`, the token across), and how many of the
// `of` (both sides') are marked.
export function tokenDiff(a, b) {
  const A = tokens(a), B = tokens(b);
  const shape = (x) => x.kind === "name" ? "\u0000" : x.kind === "comment" ? x.t.toLowerCase() : x.t;
  const pairs = [];
  let i = 0, j = 0;
  for (const d of lineDiff(A.map(shape), B.map(shape))) {
    if (d.op === " ") pairs.push([A[i++], B[j++]]);
    else if (d.op === "-") i++;
    else j++;
  }
  // A name goes with the one it is aligned with most often, both ways.
  const most = (k, v) => {
    const n = new Map();
    for (const [x, y] of pairs) if (x.kind === "name") n.set(k(x, y) + "\u0001" + v(x, y), (n.get(k(x, y) + "\u0001" + v(x, y)) || 0) + 1);
    const best = new Map();
    for (const [kv, c] of n) { const [p, q] = kv.split("\u0001"); if (c > (best.get(p)?.[1] || 0)) best.set(p, [q, c]); }
    return best;
  };
  const ab = most((x) => x.t, (x, y) => y.t), ba = most((x, y) => y.t, (x) => x.t);
  let same = 0, renamed = 0;
  for (const [x, y] of pairs) {
    const m = x.t === y.t || x.kind === "comment" && x.t.toLowerCase() === y.t.toLowerCase() ? "same"
      : x.kind === "name" && ab.get(x.t)?.[0] === y.t && ba.get(y.t)?.[0] === x.t ? "renamed" : null;
    if (!m) continue;
    x.mark = y.mark = m; x.with = y; y.with = x;
    if (m === "same") same += 2; else renamed += 2;
  }
  return { a: A, b: B, same, renamed, of: A.length + B.length };
}

// ---------- what the students say ----------
// Their issue form's fields come back as "### <label>\n\nanswer" sections. The
// labels are built as in scripts/eval_form.py's label(); keep the two alike.
export const NOTES = "Anything else we should know?";
export function formLabel(item) {
  const what = item.kind === "implemented" ? "Implemented" : "Evaluated";
  return `${what}: ${item.text}` + (item.variant ? ` (only for the ${item.variant} version)` : "");
}
export function parseAnswers(body, items) {
  const byLabel = new Map(items.map((i) => [formLabel(i), i.id]));
  byLabel.set(NOTES, "notes");
  const out = {};
  for (const p of (body || "").split(/^### /m).slice(1)) {
    const nl = p.indexOf("\n");
    const id = byLabel.get((nl < 0 ? p : p.slice(0, nl)).trim());
    if (!id) continue;
    let value = (nl < 0 ? "" : p.slice(nl)).trim();
    if (value === "_No response_") value = "";
    out[id] = { answer: value };
  }
  return out;
}
export const STUDENT_DONE = { Done: "done", Partly: "partial", "Not done": "missing" };

// ---------- consistency ----------
// Each check reads the whole assignment and returns flags:
//   {check, id, item?, tag?, groups: [...], message, kind: "bad" | "warn" | "info"}
// `id` is stable, so a resolution stored under it in review.json stays put as
// long as the situation it describes does. A new check is one entry here.

const verdictOf = (g, id) => g.data.staff?.items?.[id]?.verdict;
const aiOf = (g, id) => g.data.ai?.items?.[id]?.status;
const tagsOf = (g) => g.data.staff?.tags || [];
const itemText = (a, id) => a.checklist.items.find((i) => i.id === id)?.text || id;
const short = (s, n = 70) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const fid = (check, key, groups) => `${check}:${key}:${[...groups].sort().join(",")}`;

export const CHECKS = [
  {
    id: "same-finding-different-verdict",
    label: "Same finding, different verdict",
    help: "Claude found the same thing in these groups, but you judged them differently. Either the finding is wrong for one of them, or the verdicts should match.",
    run(a) {
      const out = [];
      for (const item of a.checklist.items) {
        const byStatus = {};
        for (const [name, g] of Object.entries(a.groups)) {
          const s = aiOf(g, item.id), v = verdictOf(g, item.id);
          if (!s || !v) continue;
          ((byStatus[s] ||= {})[v] ||= []).push(name);
        }
        for (const [s, verdicts] of Object.entries(byStatus)) {
          if (Object.keys(verdicts).length < 2) continue;
          const groups = Object.values(verdicts).flat();
          const parts = Object.entries(verdicts).map(([v, gs]) => `${VERDICT[v]?.label || v}: ${gs.join(", ")}`);
          out.push({ check: this.id, id: fid(this.id, item.id, groups), item: item.id, groups, kind: "warn",
            message: `“${short(item.text)}” — Claude found “${STATUS[s]?.label || s}” in all of them; you judged ${parts.join("; ")}.` });
        }
      }
      return out;
    },
  },
  {
    id: "tag-not-applied",
    label: "A tag that may apply elsewhere",
    help: "You gave this tag to some groups. These other groups fall short on the same item (by your verdict, or Claude's finding where you haven't judged it), without the tag.",
    run(a) {
      const out = [];
      for (const tag of a.tags.data.tags || []) {
        if (!tag.items?.length) continue;
        const given = Object.entries(a.groups).filter(([, g]) => tagsOf(g).some((t) => t.tag === tag.id)).map(([n]) => n);
        if (!given.length) continue;
        for (const [name, g] of Object.entries(a.groups)) {
          if (given.includes(name)) continue;
          const why = tag.items.filter((id) => SHORTFALL.has(verdictOf(g, id)) ||
            (!verdictOf(g, id) && AI_SHORTFALL.has(aiOf(g, id))));
          if (!why.length) continue;
          out.push({ check: this.id, id: fid(this.id, tag.id, [name]), tag: tag.id, groups: [name], kind: "bad",
            message: `“${tag.text}” (given to ${given.length} group${given.length > 1 ? "s" : ""}, e.g. ${given[0]}) — ${name} falls short on ${why.map((id) => `“${short(itemText(a, id), 50)}”`).join(", ")} without it.` });
        }
      }
      return out;
    },
  },
  {
    id: "tag-but-met",
    label: "Tagged, but judged met",
    help: "The tag takes something away for an item you judged fully met for the same group.",
    run(a) {
      const out = [];
      const tags = Object.fromEntries((a.tags.data.tags || []).map((t) => [t.id, t]));
      for (const [name, g] of Object.entries(a.groups)) {
        for (const t of tagsOf(g)) {
          const tag = tags[t.tag];
          for (const id of [t.item, ...(tag?.items || [])].filter(Boolean)) {
            if (verdictOf(g, id) !== "met") continue;
            out.push({ check: this.id, id: fid(this.id, `${t.tag}/${id}`, [name]), tag: t.tag, item: id, groups: [name], kind: "bad",
              message: `${name}: “${tag?.text || t.tag}” given, but “${short(itemText(a, id))}” is judged met.` });
          }
        }
      }
      return out;
    },
  },
  {
    id: "untagged-shortfall",
    label: "Shortfall without a tag",
    help: "Judged partly or not met, with no tag saying what it costs. Without a tag it can't be compared with other groups.",
    run(a) {
      const out = [];
      const linked = Object.fromEntries((a.tags.data.tags || []).map((t) => [t.id, t.items || []]));
      for (const [name, g] of Object.entries(a.groups)) {
        const covered = new Set(tagsOf(g).flatMap((t) => [t.item, ...(linked[t.tag] || [])]).filter(Boolean));
        for (const item of a.checklist.items) {
          if (item.optional || !SHORTFALL.has(verdictOf(g, item.id)) || covered.has(item.id)) continue;
          out.push({ check: this.id, id: fid(this.id, item.id, [name]), item: item.id, groups: [name], kind: "warn",
            message: `${name}: “${short(item.text)}” is ${VERDICT[verdictOf(g, item.id)].label.toLowerCase()}, with no tag.` });
        }
      }
      return out;
    },
  },
  {
    id: "students-disagree",
    label: "Students say otherwise",
    help: "What the group says it did doesn't match Claude's finding, and you haven't judged the item yet. Worth a closer look.",
    run(a) {
      const out = [];
      for (const [name, g] of Object.entries(a.groups)) {
        const said = g.students?.answers;
        if (!said) continue;
        for (const item of a.checklist.items) {
          const s = STUDENT_DONE[said[item.id]?.answer], ai = aiOf(g, item.id);
          if (!s || !ai || ai === "n/a" || verdictOf(g, item.id)) continue;
          if (s === ai) continue;
          out.push({ check: this.id, id: fid(this.id, item.id, [name]), item: item.id, groups: [name], kind: "warn",
            message: `${name}: they say “${said[item.id].answer}”, Claude found “${STATUS[ai]?.label || ai}” for “${short(item.text)}”.` });
        }
      }
      return out;
    },
  },
  {
    id: "claude-wrong",
    label: "Where you disagreed with Claude",
    help: "For the record: where your verdict differs from Claude's finding. If Claude keeps making the same mistake, the other groups' findings for that item deserve more care.",
    run(a) {
      const out = [];
      for (const item of a.checklist.items) {
        const groups = Object.entries(a.groups).filter(([, g]) => agrees(g, item.id) === false).map(([n]) => n);
        if (!groups.length) continue;
        out.push({ check: this.id, id: fid(this.id, item.id, groups), item: item.id, groups, kind: "info",
          message: `“${short(item.text)}” — your verdict differs from Claude's for ${groups.join(", ")}.` });
      }
      return out;
    },
  },
];

// Flags Claude wrote into review.json after reading (AI.md), shown like the rest.
export function storedFlags(a) {
  return (a.review.data.flags || []).map((f) => ({ ...f, check: f.kind || "stored", kind: "bad", stored: true }));
}

export function allFlags(a) {
  return [...CHECKS.flatMap((c) => c.run(a)), ...storedFlags(a)];
}

export function resolutionOf(a, flag) {
  return (a.review.data.resolutions || {})[flag.id] || (flag.stored ? flag.resolution : null) || null;
}

// How far along the staff are: items with a verdict, out of the items there are.
export function progress(a, g) {
  const items = a.checklist.items.filter((i) => !i.optional && aiOf(g, i.id) !== "n/a");
  const judged = items.filter((i) => verdictOf(g, i.id)).length;
  return { judged, total: items.length };
}
