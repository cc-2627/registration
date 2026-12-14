// Runs evaldata.js's checks over a local clone of the evaluation repo, with
// made-up staff verdicts, so the checks can be tried without the page.
//   node scripts/test_evaldata.mjs ../evaluation project1_part2
import fs from "node:fs";
import path from "node:path";
import * as E from "../web/js/evaldata.js";

const [root, asg] = process.argv.slice(2);
const io = {
  async list(p) {
    const d = path.join(root, p);
    if (!fs.existsSync(d)) return [];
    return fs.readdirSync(d, { withFileTypes: true }).map((f) => ({
      name: f.name, path: path.join(p, f.name), type: f.isDirectory() ? "dir" : "file" }));
  },
  async get(p) {
    const f = path.join(root, p);
    return fs.existsSync(f) ? { data: JSON.parse(fs.readFileSync(f, "utf8")), sha: "x" } : null;
  },
  async put() { throw new Error("read-only"); },
};

const a = await E.loadAssignment(io, asg);
const names = Object.keys(a.groups);
const assert = (c, m) => { if (!c) { console.error("FAIL", m); process.exitCode = 1; } else console.log("ok  ", m); };

// Pointers are complete wherever Claude ticked something: results rest on the
// report or the raw output (a group may have written no scripts), the rest on code.
const evidence = Object.fromEntries(a.checklist.items.map((i) => [i.id, i.evidence]));
for (const [n, g] of Object.entries(a.groups)) {
  for (const [id, f] of Object.entries(g.data.ai?.items || {})) {
    if (!["done", "partial"].includes(f.status)) continue;
    if (evidence[id] === "results") assert(f.report?.length || f.results?.length, `${n} ${id}: ${f.status} has a report or results pointer`);
    else assert(f.code?.length, `${n} ${id}: ${f.status} has a code pointer`);
  }
}

// Claude's notes are a list of points.
for (const [n, g] of Object.entries(a.groups)) assert(!g.data.ai?.notes || Array.isArray(g.data.ai.notes), `${n} notes: a list`);

// Claude's opinion of their AI use: a known level for each aspect given (the
// comparison with other groups may come before the rest), and signs behind
// every verdict it commits to.
for (const [n, g] of Object.entries(a.groups)) {
  const u = g.data.ai?.usage;
  if (!u) continue;
  for (const { id, levels } of E.USAGE_ASPECTS) {
    const x = u[id];
    if (!x) continue;
    assert(levels[x.level], `${n} usage.${id}: a known level`);
    assert(x?.reasons?.length, `${n} usage.${id}: reasons as a list`);
    if (levels[x.level]?.signs !== false) assert(x.signs?.length && x.signs.every((s) => s.path || s.page || s.commit) && x.signs.every((s) => !s.other || (s.other.repo && s.other.commit && s.other.path)), `${n} usage.${id}: ${x.level} has signs`);
  }
  for (const { id } of E.USAGE_ASPECTS) if (u[id]?.alike) assert(Object.values(u[id].alike).every((x) => x.why && x.repo && x.commit && x.matches?.every((m) => m.path && m.start && m.other?.path && m.other?.start)), `${n} usage.${id}.alike: a sentence, a commit and matches per group`);
  if (u.implementation) assert(u.declared === null || u.declared?.quote, `${n} usage.declared: a quote or null`);
}

// Same finding, opposite verdicts -> flagged; a tag given to one only -> flagged for the other.
const item = a.checklist.items.find((i) => names.every((n) => a.groups[n].data.ai?.items?.[i.id]?.status === a.groups[names[0]].data.ai?.items?.[i.id]?.status));
if (item && names.length >= 2) {
  a.groups[names[0]].data.staff = { ...E.emptyStaff(), items: { [item.id]: { verdict: "met" } } };
  a.groups[names[1]].data.staff = { ...E.emptyStaff(), items: { [item.id]: { verdict: "not_met" } },
    tags: [{ tag: "t-x", item: item.id }] };
  a.tags.data.tags = [{ id: "t-x", text: "x", points: -1, items: [item.id] }];
  a.groups[names[0]].data.staff.items[item.id].verdict = "partial";
  const flags = E.allFlags(a);
  for (const f of flags) console.log("     ", f.check, "|", f.message);
  assert(flags.some((f) => f.check === "same-finding-different-verdict"), "different verdicts flagged");
  assert(flags.some((f) => f.check === "tag-not-applied" && f.groups[0] === names[0]), "missing tag flagged");
}
const it = a.checklist.items.find((i) => i.kind === "implemented");
const parsed = E.parseAnswers(`### ${E.formLabel(it)}\n\nPartly\n\n### ${E.NOTES}\n\n_No response_`, a.checklist.items);
assert(parsed[it.id]?.answer === "Partly" && parsed.notes?.answer === "", "issue answers parsed");
