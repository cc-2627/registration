// The assumptions' logic (web/js/evaldata.js): what is open, for whom, the answers.
// Run: node scripts/test_assumptions.mjs
import * as E from "../web/js/evaldata.js";

let failed = 0;
const assert = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
const refuses = async (p, what) => assert(await p.then(() => false, () => true), what);

let file = null;
const io = {
  get: async () => file && structuredClone(file),
  put: async (_, data) => (file = { data: structuredClone(data), sha: `${Math.random()}` }).sha,
};
const list = { items: [{ id: "a", who: "ana" }, { id: "b", who: "rui" }, { id: "c", who: "ana" }] };
const open = () => E.openAssumptions(list, file?.data).map((i) => i.id).join();

assert(open() === "a,b,c", "all open at first");
assert(JSON.stringify(E.assumptionsByWho(list).map(([w, x]) => [w, x.length])) === '[["ana",2],["rui",1]]', "by who checks them");
await E.answerAssumption(io, "t", "a", { answer: "right" }, "ana", "m");
await E.answerAssumption(io, "t", "b", { answer: "change", note: " 10 " }, "rui", "m");
assert(open() === "c" && file.data.items.b.note === "10" && file.data.items.a.by === "ana", "answers are kept side by side");
await refuses(E.answerAssumption(io, "t", "c", { answer: "change", note: " " }, "ana", "m"), "a change needs a note");
await refuses(E.answerAssumption(io, "t", "c", { answer: "maybe" }, "ana", "m"), "an unknown answer");
await E.answerAssumption(io, "t", "a", {}, null, "m");
assert(open() === "a,c", "reopened");
process.exit(failed ? 1 : 0);
