// The answer keys' logic (web/js/evaldata.js): views, order, the staff's decisions, CSV.
// Run: node scripts/test_keys.mjs
import * as E from "../web/js/evaldata.js";

let failed = 0;
const assert = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const keys = {
  questions: { q2: { options: { A: "", B: "" } }, q10: { options: { A: "", B: "" } } },
  flags: { g2_b: { text: "no cache", questions: ["q10"] } },
  groups: {
    g10_c: { q2: { key: "A", also: "B", confidence: "low" }, q10: { key: "B", confidence: "medium" } },
    g2_b: { q2: { key: "", also: "B", confidence: "low" }, q10: { key: "E", confidence: "high" } },
  },
};
assert(E.keyIds(keys).join() === "g2_b/q2,g10_c/q2,g2_b/q10,g10_c/q10", "question by question, in number order");
assert(E.keyIds(keys, "check").join() === "g2_b/q2,g10_c/q2,g2_b/q10", "to check: low confidence and red flags");
assert(E.keyIds(keys, "medium").join() === "g10_c/q10", "medium confidence");

// An in-memory repository that refuses a put over a newer version, as GitHub does.
const files = new Map();
const io = {
  get: async (p) => files.has(p) ? structuredClone(files.get(p)) : null,
  put: async (p, data, sha) => {
    if ((files.get(p)?.sha ?? null) !== (sha ?? null)) throw Object.assign(new Error("stale"), { status: 409 });
    files.set(p, { data: structuredClone(data), sha: `${Math.random()}` });
    return { content: { sha: files.get(p).sha } };
  },
};
const path = "t/keys/review.json", review = () => files.get(path).data;
await E.confirmKey(io, "t", "g2_b/q2", { key: "A", also: "", note: "why" }, "ana", "m");
await E.confirmKey(io, "t", "g10_c/q2", { key: "A", also: "B", note: "" }, "rui", "m");
const k = E.keyOf(keys, "g2_b/q2", review());
assert(k.key === "A" && k.also === "" && k.by === "ana" && k.note === "why", "the staff's key wins, an emptied one included");
assert(k.proposed.also === "B", "the proposed key is kept beside it");
assert(E.nextKey(keys, review(), "check", "g10_c/q2") === "g2_b/q10", "next: the following one nobody settled");
assert(E.nextKey(keys, { groups: {} }, "check", "g2_b/q10") === "g2_b/q2", "next: from the start after the last");

const csv = E.keysCsv(keys, review()).trim().split("\n");
assert(csv[0] === "group,q2,q2_also_accept,q10,q10_also_accept,to_check", "CSV header");
assert(csv[1] === "g2_b,A,,E,,q10", "CSV row with the staff's key and what is left to check");
assert(csv[2] === "g10_c,A,B,B,,", "CSV row confirmed as proposed");

await E.confirmKey(io, "t", "g2_b/q2", {}, null, "m");
assert(!review().groups.g2_b && review().groups.g10_c.q2, "reopening drops only that key");
process.exit(failed ? 1 : 0);
