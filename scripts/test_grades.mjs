// A test's grades (web/js/evaldata.js): marking rules, best questions, summary, CSV.
// Run: node scripts/test_grades.mjs
import * as E from "../web/js/evaldata.js";

let failed = 0;
const assert = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const mark = (rule, got, key, also = "") => E.MARKING[rule].mark(new Set(got), new Set(key), new Set(also));
assert(mark("exact", "AC", "AC") === 1 && mark("exact", "A", "AC") === 0 && mark("exact", "ABC", "AC") === 0, "exact: only the same letters");
assert(mark("exact", "ACD", "AC", "D") === 1 && mark("exact", "AC", "AC", "D") === 1, "exact: accepted letters, marked or not");
assert(mark("exact", "", "") === 1 && mark("exact", "", "A") === 0 && mark("exact", "D", "", "D") === 1, "exact: nothing marked");
assert(mark("partial", "A", "AC") === 0.5 && mark("partial", "AB", "AC") === 0 && mark("partial", "B", "AC") === 0, "partial: a wrong letter cancels a right one, never below zero");
assert(mark("partial", "AD", "AC", "D") === 0.5 && mark("partial", "", "AC") === 0 && mark("partial", "B", "") === 0, "partial: accepted letters, blank, empty key");
assert(mark("any", "A", "AC") === 1 && mark("any", "AB", "AC") === 1 && mark("any", "D", "AC", "D") === 0.5 && mark("any", "B", "AC", "D") === -0.5, "any: one right letter is enough, an accepted one is half, only wrong ones cost half");
assert(mark("any", "", "AC") === 0 && mark("any", "E", "E") === 0 && mark("any", "AE", "E") === 1 && mark("any", "", "") === 1, "any: blank, E alone waits to be read, empty key");

const q = (...reads) => Object.fromEntries(reads.map((read, i) => [`q${i + 1}`, { read, columns: [read], doubts: [] }]));
const sheet = (number, ...reads) => ({ number: { read: number, doubts: [] }, answers: q(...reads) });
const sheets = { layout: { rows: {} }, sheets: { p1: sheet("11", "A", "B", "C"), p2: sheet("12", "A", "C", ""), p3: sheet("99", "A", "B", "C"), p4: sheet("21", "D", "D", "D") } };
const k = (key) => ({ key }), keys = {
  questions: { q1: {}, q2: {}, q3: {} }, grading: { best: 2 },
  groups: { g1_11_12: { q1: k("A"), q2: k("BC"), q3: k("C") }, g2_21: { q1: k("A"), q2: k("B"), q3: k("C") } },
};
const none = { sheets: {} }, noKeys = { groups: {} };
const grades = (rule, r = none, kr = noKeys) => Object.fromEntries(E.testGrades(sheets, keys, r, kr, rule).students.map((s) => [s.id, s.grade]));
assert(JSON.stringify(grades("exact")) === '{"p1":20,"p2":10,"p4":0}', "the best questions, each group's own key");
assert(grades("partial").p2 === 15, "partial credit");
assert(grades("any").p2 === 20 && grades("any").p4 === 0, "any right letter; penalties never take a grade below 0");
assert(E.testGrades(sheets, keys, none, noKeys, "exact").unmatched[0].id === "p3", "a number in no group is not graded");
const fixed = { sheets: { p3: { number: "12", answers: {}, by: "ana" }, p4: { answers: { q1: "A" }, by: "ana" } } };
assert(grades("exact", fixed).p3 === 20 && grades("exact", fixed).p4 === 10, "the graders' corrections count");
assert(grades("exact", none, { groups: { g2_21: { q1: { key: "D", also: "", by: "ana" } } } }).p4 === 10, "the settled keys count");
assert(E.gradingOf({ questions: { q1: {}, q2: {} } }).best === 2, "every question counts unless said otherwise");

const s = E.gradeSummary(E.testGrades(sheets, keys, none, noKeys, "exact"), 20);
assert(s.pass === 2 && s.fail === 1 && s.mean === 10 && s.median === 10, "pass, fail, mean, median");
assert(s.bins.length === 21 && s.bins[20].length === 1 && s.bins[0][0].id === "p4", "histogram");
assert(s.groups.all === 1 && s.groups.some === 0 && s.groups.none === 1, "groups");
assert(E.gradeSummary({ students: [] }, 20).mean === 0, "no students");

const taken = (...marks) => ({ students: marks.map(([q1, q2, q3]) => ({ marks: { q1, q2, q3 } })) });
const stats = E.questionStats(taken([1, 1, 1], [1, 0.5, 1], [0, 0, 1], [0, 0, 1]), keys), flags = (i) => stats[i].flags.map((f) => f.label).join();
assert(stats[1].full === 0.25 && stats[1].mean === 0.375 && stats[1].n === 4, "questions: fully right, average credit");
assert(stats[0].separates > 0.9 && flags(0) === "separates well", "questions: goes with the rest of the test");
assert(stats[2].separates === null && flags(2) === "very easy", "questions: everyone right separates nobody");
assert(E.questionStats(taken([1, 0, 0], [0, 1, 1]), keys)[0].separates < -0.9, "questions: the weak do better");
assert(E.questionStats({ students: [] }, keys).length === 0, "questions: no students");

const csv = E.gradesCsv(sheets, keys, fixed, noKeys).trim().split("\n");
assert(csv[0] === "sheet,number,group,exact,partial,any,confirmed_by" && csv[2] === "p2,12,g1_11_12,10.00,15.00,20.00," && csv[3] === "p3,12,g1_11_12,20.00,20.00,20.00,ana", "CSV with every rule");
process.exit(failed ? 1 : 0);
