// The answer-sheet review (evaldata.js) over a made-up export, with an
// in-memory repository: row order, corrections, two graders confirming at
// once, and the CSV.
//   node scripts/test_sheets.mjs
import * as E from "../web/js/evaldata.js";

const assert = (c, m) => { if (!c) { console.error("FAIL", m); process.exitCode = 1; } else console.log("ok  ", m); };
const box = [0, 0, 10, 10];
const sheets = {
  layout: { page: [100, 100], columns: ["first", "fixA"], header: box, number: box, rows: { q1: box, q2: box, q3: box } },
  sheets: {
    s_p2: { image: "s_p2.jpg", number: { read: "12345", bubbles: "12345", handwritten: "12345", confidence: [], doubts: [] },
      answers: { q1: { read: "A", columns: ["A", ""], doubts: [] }, q2: { read: "C", columns: ["B", "C"], doubts: ["corrected"] }, q3: { read: "", columns: ["", ""], doubts: ["blank"] } } },
    s_p10: { image: "s_p10.jpg", number: { read: "1943", bubbles: "", handwritten: "1943", confidence: [], doubts: ["no bubbles"] },
      answers: { q1: { read: "B", columns: ["B", ""], doubts: [] }, q2: { read: "D", columns: ["D", ""], doubts: [] }, q3: { read: "E", columns: ["E", ""], doubts: [] } } },
  },
};

// Doubtful rows first, in sheet order within each half.
assert(E.sheetRows(sheets, "s_p2").map((r) => r.id).join() === "q2,q3,number,q1", "doubtful rows first");
assert(E.sheetRows(sheets, "s_p10")[0].id === "number", "a number with no bubbles comes first");

// What was written beside the bubbles reaches its row, and only that row.
const beside = structuredClone(sheets);
Object.assign(beside.sheets.s_p10.answers.q2, { read: "DF", columns: ["DF", ""], doubts: ["writing beside"], written: { text: "F", adds: "F" } });
const [first, ...others] = E.sheetRows(beside, "s_p10").filter((r) => r.id !== "number");
assert(first.id === "q2" && first.value === "DF" && first.written.text === "F" && others.every((r) => !r.written), "writing beside the bubbles comes with its row, first");

// A number outside the roster puts its row first; with no roster nothing is checked.
const withRoster = { ...sheets, roster: ["19432"] };
assert(E.inRoster(sheets, "12345") && !E.inRoster(withRoster, "12345") && E.inRoster(withRoster, "19432"), "the roster is checked when there is one");
assert(E.sheetRows(withRoster, "s_p2").map((r) => r.id).join() === "number,q2,q3,q1", "a number not in the roster comes first");

// The crosscheck: outside, repeated and missing, before and after a correction.
const course = { ...sheets, roster: ["12345", "19432", "80001"] };
const fixed = { sheets: { s_p10: { number: "12345" } } };
assert(JSON.stringify(E.crosscheck(course)) === '{"outside":[{"id":"s_p10","number":"1943"}],"repeated":[],"missing":["19432","80001"]}', "crosscheck: outside and missing");
assert(JSON.stringify(E.crosscheck(course, fixed)) === '{"outside":[],"repeated":[{"number":"12345","ids":["s_p2","s_p10"]}],"missing":["19432","80001"]}', "crosscheck: a correction counts, repeated numbers found");
assert(E.numberProblems(course, "s_p2", "12345", fixed).join() === "12345: also on s_p10" && !E.numberProblems(course, "s_p2", "12345").length, "a repeated number is a problem on its sheet");
assert(E.sheetRows(course, "s_p2", fixed)[0].id === "number", "a repeated number comes first");
assert(E.nearNumbers(course, "19431").join() === "19432" && E.nearNumbers(course, "?9432").join() === "19432" && !E.nearNumbers(course, "12344").length, "near numbers: one digit away, without a sheet");
assert(E.crosscheck(sheets).missing.length === 0 && E.crosscheck(sheets).outside.length === 0, "no roster, nothing to check against");

// Only what differs from the reading is kept, and laid back over it.
const rows = E.sheetRows(sheets, "s_p10").map((r) => r.id === "number" ? { ...r, value: "19432" } : r.id === "q2" ? { ...r, value: "B" } : r);
const fix = E.sheetCorrections(rows);
assert(JSON.stringify(fix) === '{"answers":{"q2":"B"},"number":"19432"}', "corrections keep only changes");
assert(JSON.stringify(E.sheetCorrections(E.sheetRows(sheets, "s_p2"))) === '{"answers":{}}', "an unchanged sheet keeps nothing");

// An in-memory repository whose put fails when the sha is stale, as GitHub does.
const files = new Map();
let n = 0;
const io = {
  async get(p) { return files.has(p) ? structuredClone(files.get(p)) : null; },
  async put(p, data, sha) {
    if ((files.get(p)?.sha || null) !== (sha || null)) throw Object.assign(new Error("conflict"), { status: 409 });
    files.set(p, { data: structuredClone(data), sha: `v${++n}` });
    return `v${n}`;
  },
};
// Two graders confirm at once: rui read review.json before ana's write landed,
// so his first put is refused and he retries over hers.
await E.confirmSheet(io, "t", "s_p10", fix, "ana", "m");
const realGet = io.get;
let reads = 0;
io.get = async (p) => (reads++ ? realGet(p) : null);
await E.confirmSheet(io, "t", "s_p2", {}, "rui", "m");
io.get = realGet;
assert(reads === 2, "a stale write is retried");
const review = files.get("t/sheets/review.json").data;
assert(review.sheets.s_p10?.by === "ana" && review.sheets.s_p2?.by === "rui", "concurrent confirmations both kept");
assert(E.sheetRows(sheets, "s_p10", review).find((r) => r.id === "number").value === "19432", "a confirmed correction is the row's value");

// The CSV: sheets in page order, corrections applied, who confirmed.
const csv = E.sheetsCsv(sheets, review).trim().split("\n");
assert(csv[0] === "sheet,number,q1,q2,q3,confirmed_by", "CSV header");
assert(csv[1] === "s_p2,12345,A,C,,rui", "CSV row as read");
assert(csv[2] === "s_p10,19432,B,B,E,ana", "CSV row corrected, numeric order");

// Reopening drops the sheet's review.
await E.confirmSheet(io, "t", "s_p10", {}, null, "m");
assert(!files.get("t/sheets/review.json").data.sheets.s_p10, "reopen removes the confirmation");

// After a confirmation: on to the next sheet left, not back to one skipped earlier.
const five = { sheets: { p1: {}, p2: {}, p3: {}, p10: {}, p11: {} } };
const by = (at, who = "ana") => ({ by: who, at });
const some = { sheets: { p1: by("2026-01-01T10:00"), p3: by("2026-01-01T10:05"), p11: by("2026-01-01T10:09", "rui") } };
assert(E.nextSheet(five, some, { from: "p3" }) === "p10", "the next sheet follows the one confirmed, skipping p2");
assert(E.nextSheet(five, some, { from: "p11" }) === "p2", "the skipped sheet returns at the end");
assert(E.nextSheet(five, some, { by: "ana" }) === "p10", "a reload picks up after the grader's last sheet");
assert(E.nextSheet(five, null, { by: "ana" }) === "p1", "with nothing confirmed, the first sheet");
assert(E.nextSheet({ sheets: { p1: {} } }, some, { from: "p1" }) === null, "none left");
