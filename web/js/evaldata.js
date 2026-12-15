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
        out.set(name, { name, path: pre + name, type: more.length ? "dir" : "file" });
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
export async function loadAssignment(io, name, { onStart, onGroup } = {}) {
  const [checklist, tags, review, claims, listing, undelivered] = await Promise.all([
    io.get(`${name}/checklist.json`), io.get(`${name}/tags.json`), io.get(`${name}/review.json`), io.get(claimsPath(name)),
    io.list(`${name}/groups`), io.get(`${name}/undelivered.json`),
  ]);
  if (!checklist) throw new Error(`There is no ${name}/checklist.json in the evaluation repository.`);
  const files = listing.filter((f) => f.type === "file" && f.name.endsWith(".json"));
  const a = {
    name, checklist: checklist.data,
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
  for (const d of dirs) if ((await io.list(d.name)).some((f) => f.name === "checklist.json")) out.push(d.name);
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
