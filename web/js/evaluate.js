// The Evaluate page: staff claim a group, read its report here, then go through
// each item with the code and the report's words beside it and the group's own
// account, then (on request, at the end) Claude's findings; then look for
// inconsistencies across groups. Data and checks live in evaldata.js.

import { $, setStatus } from "./dom.js";
import { gh, ghRaw } from "./github.js";
import { ctx } from "./state.js";
import * as E from "./evaldata.js";
import { loadPdf, showQuote, showDoc } from "./pdfquote.js";
import { kept, drop } from "./store.js";

const st = { io: null, asg: null, a: null, group: null, tab: "tasks", touched: null, pdf: {}, code: {}, debugAI: false, opened: new Map() };

// A tiny element builder: h("div.card", {onclick}, child, "text", ...).
function h(tag, attrs, ...kids) {
  const [name, ...classes] = tag.split(".");
  const el = document.createElement(name);
  if (classes.length) el.className = classes.join(" ");
  if (attrs && (typeof attrs !== "object" || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el[k] = v; else if (k in el && k !== "list") el[k] = v; else el.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k);
  return el;
}
// A large box over the page, closed by its button, Esc or a click outside it.
function dialog(title, ...body) {
  const dlg = h("dialog.eval-cmp-dialog",
    h("div.row.dialog-head", h("h3", title),
      h("button.btn", { type: "button", style: "margin-left:auto", onclick: () => dlg.close() }, "Close")),
    ...body);
  dlg.addEventListener("close", () => dlg.remove());
  dlg.addEventListener("click", (e) => {
    const r = dlg.getBoundingClientRect();
    if (e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dlg.close();
  });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
const pill = (text, kind) => h(`span.pill${kind ? "." + kind : ""}`, text);
const blob = (repo, commit, path, s, e) =>
  `https://github.com/${ctx.org}/${repo}/blob/${commit}/${path}${s ? `#L${s}${e && e !== s ? `-L${e}` : ""}` : ""}`;
const now = () => new Date().toISOString();
const SNIPPET_LINES = 60;   // longer pointers are cut, with a "⋯" to open the rest

// ---------- tabs: a new view of the assignment is one entry ----------
// `when(a)`: the part has what the tab shows; by default, a checklist.
const TABS = [
  { id: "tasks", label: "Tasks", render: renderTasks },
  { id: "group", label: "Group", render: renderGroup },
  { id: "grid", label: "All groups", render: renderGrid },
  { id: "consistency", label: "Consistency", render: renderConsistency },
  { id: "tags", label: "Tags", render: renderTags },
  { id: "summary", label: "Summary", render: renderSummary, project: true },
  { id: "sheets", label: "Answer sheets", render: renderSheets, when: (a) => !!a.sheets },
  { id: "keys", label: "Answer keys", render: renderKeys, when: (a) => !!a.keys },
  { id: "grades", label: "Grades", render: renderGrades, when: (a) => !!a.sheets && !!a.keys },
  { id: "assumptions", label: "Assumptions", render: renderAssumptions, when: (a) => !!a.assumptions },
];
const shows = (t) => !!st.a && (t.when ? t.when(st.a) : !!st.a.checklist);

export async function openEvaluate() {
  $("evalSignedOut").hidden = !!ctx.token;
  $("evalApp").hidden = !ctx.token;
  if (!ctx.token) return;
  if (st.io) return;   // already loaded; the view keeps its state
  st.io = E.githubIO(gh, ctx.token, ctx.org, E.EVAL_REPO, kept);
  setStatus("evalStatus", "Reading the evaluation repository…");
  try {
    const names = await E.listAssignments(st.io);
    if (!names.length) return setStatus("evalStatus", `No assignments with a checklist in ${ctx.org}/${E.EVAL_REPO}.`, "bad");
    // The dropdown picks the project; its parts are all loaded, and chosen from the Tasks list.
    const sel = $("evalAsg");
    st.names = names;
    const projects = [...new Set(names.map(E.claimScope))];
    sel.replaceChildren(...projects.map((n) => h("option", { value: n }, n)));
    sel.onchange = () => loadProject(sel.value);
    $("evalTabs").replaceChildren(...TABS.map((t) => h("button", {
      type: "button", role: "tab", onclick: () => go(t.id),
    }, t.label)));
    $("evalReload").onclick = () => loadProject(E.claimScope(st.asg), st.asg, { reload: true });
    $("evalBody").addEventListener("toggle", remember, true);
    debugToggle();
    await loadProject(projects[0]);
  } catch (e) {
    st.io = null;
    setStatus("evalStatus", e.message, "bad");
  }
}

// Debugging: Claude's findings shown everywhere (the items too, report read or not),
// without recording that anyone saw them. Remembered per browser. New findings show
// on Reload: the page never reloads on its own.
const DEBUG_KEY = "bedel-eval-debug-ai";
function debugToggle() {
  const box = $("evalDebugAI");
  try { box.checked = localStorage.getItem(DEBUG_KEY) === "1"; } catch {}
  const apply = () => {
    st.debugAI = box.checked;
    try { if (box.checked) localStorage.setItem(DEBUG_KEY, "1"); else localStorage.removeItem(DEBUG_KEY); } catch {}
    if (st.a) render();
  };
  box.onchange = apply;
  apply();
}

const leaveOk = () => !(st.touched && dirty()) || confirm("You have unsaved changes for this group. Leave them?");

// Every part of a project, loaded together: claims cover them all.
// `reload`: ask GitHub again for what this browser keeps (the students' answers).
async function loadProject(scope, part, { reload = false } = {}) {
  if (!leaveOk()) { $("evalAsg").value = E.claimScope(st.asg); return; }
  st.io.refresh();
  setStatus("evalStatus", `Loading ${scope}…`);
  $("evalAsg").value = scope;
  const names = st.names.filter((n) => E.claimScope(n) === scope);
  part = names.includes(part) ? part : names[0];
  // A project not on screen yet fills in group by group; a reload swaps in at the end,
  // so what is on screen doesn't flicker.
  const live = !st.asg || E.claimScope(st.asg) !== scope;
  const parts = {};
  let drawing = null;
  const redraw = () => drawing ||= setTimeout(() => {
    drawing = null;
    setStatus("evalStatus", `Loading ${scope}… ${groupsOfProject().length} groups so far.`);
    if (st.tab !== "group") render();
  }, 300);
  if (live) { st.parts = parts; st.asg = null; st.a = null; }
  const loaded = await Promise.all(names.map((n) => E.loadAssignment(st.io, n, {
    onStart: (a) => {
      parts[n] = a;
      if (live && n === part) { st.asg = n; st.a = a; st.touched = fresh(); }
    },
    onGroup: async (a, g) => { if (live) redraw(); await loadStudents(a, g, reload); if (live) redraw(); },
  })));
  clearTimeout(drawing);
  st.parts = Object.fromEntries(names.map((n, i) => [n, loaded[i]]));
  st.touched = fresh();
  selectPart(part, { tab: st.tab });
  setStatus("evalStatus", `${groupsOfProject().length} groups, ${names.length} parts.`, "ok");
}

// One part of the loaded project; the open group stays open.
function selectPart(name, { group = st.group, tab = st.tab } = {}) {
  if (name !== st.asg && !leaveOk()) return false;
  if (name !== st.asg || group !== st.group) st.touched = fresh();
  st.asg = name;
  st.a = st.parts[name];
  st.group = st.a.groups[group] ? group : null;
  st.tab = tab === "group" && !st.group ? "tasks" : tab;
  render();
  return true;
}
const partLabel = (name) => name.match(/_part(\d+)$/) ? `Part ${name.match(/_part(\d+)$/)[1]}` : name;
// The loaded parts in order (they arrive in any order while loading).
const partNames = () => Object.keys(st.parts || {}).sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
const groupsOfProject = () => [...new Set(Object.values(st.parts || {}).flatMap((a) => [...Object.keys(a.groups), ...a.undelivered]))].sort();
const notDelivered = () => pill("Not delivered", "bad");

// The parts as buttons, the current one pressed: on every tab that shows one part.
function partSwitch() {
  return h("div.row.eval-parts", partNames().map((n) => h("button.btn.small", { type: "button", "aria-pressed": String(n === st.asg),
    onclick: () => selectPart(n) && scrollTo(0, 0) }, partLabel(n))));
}

// Kept in this browser until Reload: repositories lock at the hard deadline, so answers rarely change.
async function loadStudents(a, name, reload = false) {
  const g = a.groups[name];
  const repo = g.data.repo, key = `issues:${ctx.org}/${repo}`;
  g.students = null;
  try {
    if (reload) await drop(key);
    const issues = await kept(key, () => gh(ctx.token, "GET", `/repos/${ctx.org}/${repo}/issues?labels=${E.LABEL}&state=all&per_page=100`)
      .then((xs) => xs.map(({ title, created_at, html_url, user, body, pull_request }) => ({ title, created_at, html_url, user: { login: user?.login }, body, pull_request }))));
    const mine = issues.filter((i) => !i.pull_request && (i.title || "").includes(a.name))
      .sort((x, y) => y.created_at.localeCompare(x.created_at));
    if (mine.length) g.students = { url: mine[0].html_url, by: mine[0].user?.login, at: mine[0].created_at,
      answers: E.parseAnswers(mine[0].body, a.checklist.items), count: mine.length };
  } catch { /* no issues, or no access: shown as "not answered" */ }
}

const fresh = () => ({ items: new Set(), comments: new Set(), tags: false, grade: false, notes: null, aiSeen: null, dismissed: new Set() });
const dirty = () => st.touched.items.size || st.touched.comments.size || st.touched.tags || st.touched.grade || st.touched.notes || st.touched.aiSeen || st.touched.dismissed.size;

function go(tab) {
  if (tab === "group" && !st.group) tab = "tasks";
  st.tab = tab;
  render();
}

function render() {
  if (st.a && !shows(TABS.find((t) => t.id === st.tab))) st.tab = (TABS.find((t) => shows(t) && t.id !== "group") || TABS[0]).id;
  for (const [i, b] of [...$("evalTabs").children].entries()) {
    b.setAttribute("aria-selected", String(TABS[i].id === st.tab));
    b.hidden = !!st.a && !shows(TABS[i]);
    if (TABS[i].id === "group") { b.textContent = `Group ${st.group || ""}`; b.hidden ||= !st.group; }
  }
  const body = $("evalBody");
  body.replaceChildren();
  if (!st.a) return;
  const tab = TABS.find((t) => t.id === st.tab);
  if (st.tab !== "tasks" && !tab.project) body.append(partSwitch());
  tab.render(body);
  restoreDetails();
}

// Every <details> on the tab (cards, "Show details", pointers…) stays open or shut as the
// grader left it when the tab is drawn again (a tag, a save, a reload draw it again):
// known by part, group, tab and its summaries from the tab down (a `data-key`, or the
// summary's first piece of text), with a count for twins.
function detailsKeys() {
  const root = $("evalBody"), seen = new Map(), out = new Map();
  for (const d of root.querySelectorAll("details")) {
    const path = [];
    for (let x = d; x && x !== root; x = x.parentElement) {
      if (x.tagName === "DETAILS") path.unshift(x.dataset.key || x.querySelector(":scope > summary")?.firstChild?.textContent.trim() || "");
    }
    const k = `${st.asg}:${st.group}:${st.tab}:${path.join(" › ")}`, n = seen.get(k) || 0;
    seen.set(k, n + 1);
    out.set(d, `${k}#${n}`);
  }
  return out;
}
function restoreDetails() {
  for (const [d, k] of detailsKeys()) if (st.opened.has(k) && d.open !== st.opened.get(k)) d.open = st.opened.get(k);
}
function remember(e) {
  if (e.target.tagName !== "DETAILS") return;
  st.opened.set(detailsKeys().get(e.target), e.target.open);
  // What it just made (lazy, fold) may hold details the grader had open.
  if (e.target.open) setTimeout(restoreDetails);
}

// ---------- answer keys: settle each group's answers to a test ----------
// The proposed keys come from the groups' code and reports (keys.json); the ones it
// was unsure of come first. Each is shown with its question and, inline, the code and
// report passages it rests on; the grader sets the letters and confirms.
const keyReview = () => st.a.keyReview.data;
const openKey = (id) => { st.key = id; render(); };
const groupNo = (group) => group.split("_")[0];
// Text with code between backticks.
const withCode = (t) => t.split("`").map((x, i) => i % 2 ? h("code", x) : x);

function renderKeys(body) {
  const { keys } = st.a, done = (id) => !!E.keyOf(keys, id, keyReview()).by;
  st.keyView ||= "check";
  const ids = E.keyIds(keys, st.keyView);
  if (!ids.includes(st.key)) st.key = E.nextKey(keys, keyReview(), st.keyView) || ids[0];
  const chip = (id, label) => h("button.btn.small", { type: "button", "aria-pressed": String(id === st.key), title: id, onclick: () => openKey(id) },
    label, done(id) ? " ✓" : "");
  const questions = [...new Set(ids.map((id) => E.keyParts(id).q))];
  body.append(
    h("p.hint", "What each group should have marked, worked out from its code and report at the graded commit. Check the answer against the evidence, change the letters if needed, then confirm."),
    ...Object.entries(keys.flags || {}).map(([group, f]) => h("div.key-flag", { role: "alert" }, h("strong", `⚑ ${groupNo(group)}`), " ", f.text,
      h("div.sheet-chips", f.questions.map((q) => h("button.btn.small", { type: "button", onclick: () => { st.keyView = "check"; openKey(`${group}/${q}`); } }, q.toUpperCase(), done(`${group}/${q}`) ? " ✓" : ""))))),
    h("div.row.key-views", Object.entries(E.KEY_VIEWS).map(([v, { label }]) => {
      const all = E.keyIds(keys, v);
      return h("button.btn.small", { type: "button", "aria-pressed": String(v === st.keyView), onclick: () => { st.keyView = v; render(); } }, `${label} (${all.filter(done).length} of ${all.length} confirmed)`);
    }), h("button.btn.small", { type: "button", style: "margin-left:auto", onclick: () => saveText(`${st.asg}-keys.csv`, E.keysCsv(keys, keyReview())) }, "Download CSV")),
    h("div.key-list", questions.map((q) => h("div.key-line", h("strong", q.toUpperCase()),
      h("div.sheet-chips", ids.filter((id) => E.keyParts(id).q === q).map((id) => chip(id, groupNo(E.keyParts(id).group))))))));
  body.append(st.key ? keyCard(st.key) : h("p.hint", "Nothing here."));
}

function keyCard(id) {
  const { keys } = st.a, { group, q } = E.keyParts(id), p = keys.groups[group][q], question = keys.questions[q];
  const saved = E.keyOf(keys, id, keyReview()), flag = E.keyFlag(keys, id);
  // What the grader set and has not confirmed yet.
  const edit = () => (st.keyEdits ||= {})[id] || {}, value = () => ({ ...saved, ...edit() }), v = value();
  const letters = Object.keys(question.options);
  const keep = (change) => { st.keyEdits[id] = { ...edit(), ...change }; };
  const set = (change) => { keep(change); render(); };
  // A letter is either to be marked or accepted, never both.
  const without = (from, x) => [...from].filter((l) => !x.includes(l)).join("");
  const changed = Object.entries(saved.proposed).some(([k, x]) => x !== v[k]);
  const confirm = async (by) => {
    setStatus("evalStatus", by ? "Confirming…" : "Reopening…");
    try {
      st.a.keyReview = await E.confirmKey(st.io, st.asg, id, value(), by, `${by ? "Confirm" : "Reopen"} the ${st.asg} key of ${group}, ${q}, by ${ctx.login}`);
      delete st.keyEdits[id];
      if (by) st.key = E.nextKey(keys, keyReview(), st.keyView, id) || id;
      setStatus("evalStatus", `${by ? "Confirmed" : "Reopened"} ${groupNo(group)} ${q.toUpperCase()}.`, "ok");
    } catch (e) { setStatus("evalStatus", e.message, "bad"); }
    render();
  };
  const role = (l) => v.key.includes(l) ? pill("mark", "ok") : v.also.includes(l) ? pill("accepted", "warn") : null;
  return h("div.card.key",
    h("div.row", h("h3", `${q.toUpperCase()} · ${group}`), pill(`${p.confidence} confidence`, { low: "bad", medium: "warn", high: "ok" }[p.confidence]),
      flag ? pill("red flag", "bad") : null, saved.by ? pill(`confirmed by ${saved.by}`, "ok") : null, Object.keys(edit()).length ? pill("unsaved changes", "warn") : null),
    h("p", h("strong", withCode(question.text))),
    question.code ? h("pre.eval-snippet", question.code) : null,
    h("ul.key-options", letters.map((l) => h(`li${role(l) ? ".on" : ""}`, h("strong", l), h("span", withCode(question.options[l])), role(l)))),
    p.note ? h("p", p.note) : null,
    p.rule ? h("p.hint", `Rule: ${p.rule}`) : null,
    p.evidence ? h("p.hint", `Evidence: ${p.evidence}`) : null,
    keyEvidence(group, question, p),
    h("div.key-edit",
      h("span", "To mark"), letterEdit({ value: v.key }, (_, x) => set({ key: x, also: without(v.also, x) }), letters),
      h("span", "Also accepted"), letterEdit({ value: v.also }, (_, x) => set({ also: x, key: without(v.key, x) }), letters)),
    changed ? h("p.hint", `Proposed: ${saved.proposed.key || "none"}${saved.proposed.also ? `, ${saved.proposed.also} accepted` : ""}`) : null,
    h("textarea.wide", { rows: 1, placeholder: "Note (why)", value: v.note, oninput: (e) => keep({ note: e.target.value }) }),
    h("div.row", h("button.btn.primary", { type: "button", onclick: () => confirm(ctx.login) }, saved.by ? "Confirm again" : "Confirm key"),
      saved.by ? h("button.btn", { type: "button", onclick: () => confirm(null) }, "Reopen") : null));
}

// The report passages and code lines behind a key, shown as on a group's items. Each names the
// part it is in, whose group file has the repository, the graded commit and the report.
function keyEvidence(group, question, p) {
  const box = h("div.eval-evidence"), pieces = [...(p.report || []).map((r) => ({ show: "report", r })), ...(p.code || []).map((r) => ({ show: "code", r }))];
  const parts = [...new Set([...question.parts, ...pieces.map(({ r }) => r.part)])];
  box.append(h("p.hint", "Loading…"));
  Promise.all(parts.map(async (part) => [part, (await st.io.get(`${part}/groups/${group}.json`))?.data])).then((found) => {
    const data = Object.fromEntries(found);
    // These notes are the key's reasons, not findings to hide: shown from the start.
    const as = (part) => ({ data: { ...data[part], group, staff: { ai_seen: { [ctx.login]: true } } } });
    const links = found.filter(([, d]) => d).map(([part, d]) => h("span", `${part}: `,
      h("a", { href: `https://github.com/${ctx.org}/${d.repo}/tree/${d.commit}`, target: "_blank", rel: "noopener" }, `code at ${d.commit.slice(0, 7)}`),
      d.report?.path ? [" · ", h("a", { href: blob(d.repo, d.commit, d.report.path), target: "_blank", rel: "noopener" }, "report")] : " · no report"));
    box.replaceChildren(h("div.row.hint", links),
      ...pieces.flatMap(({ show, r }) => data[r.part] ? SHOW[show](as(r.part), { evidence: show }, { [show]: [r] }) : [h("p.hint", `${r.part} has no evaluation of ${group}.`)]));
  }).catch((e) => box.replaceChildren(pill(`Couldn't load the evidence: ${e.message}`, "bad")));
  return box;
}

// ---------- assumptions: what was taken for granted and somebody has to check ----------
// Where an item's `see` leads: a tab that can be linked to is one entry here.
const SEE = {
  keys: (id) => { st.keyView = "all"; openKey(id); },
  sheets: (id) => openSheet(id),
  grades: () => render(),
};
const seeButton = ({ tab, id, label }) => h("button.btn.small", { type: "button", onclick: () => { st.tab = tab; SEE[tab](id); scrollTo(0, 0); } }, label || id);
const assumptionReview = () => st.a.assumptionReview.data;
const openAssumptionCount = () => st.a.assumptions ? E.openAssumptions(st.a.assumptions, assumptionReview()).length : 0;

function renderAssumptions(body) {
  const { assumptions } = st.a, total = assumptions.items.length;
  body.append(
    h("p.hint", "What was assumed while preparing this, for somebody to check. An answer is only recorded here: the keys and grades change when someone applies it."),
    h("p", h("strong", `${total - openAssumptionCount()} of ${total} checked`)),
    ...E.assumptionsByWho(assumptions).flatMap(([who, items]) => [h("h3", `For ${who}`), ...items.map(assumptionCard)]));
}

function assumptionCard(item) {
  const saved = assumptionReview().items?.[item.id], notes = (st.assumptionNotes ||= {});
  const answer = async (answer, by = ctx.login) => {
    setStatus("evalStatus", "Saving…");
    try {
      st.a.assumptionReview = await E.answerAssumption(st.io, st.asg, item.id, { answer, note: notes[item.id] ?? saved?.note }, by,
        `${by ? `Answer (${answer})` : "Reopen"} the ${st.asg} assumption ${item.id}, by ${ctx.login}`);
      delete notes[item.id];
      setStatus("evalStatus", by ? "Saved." : "Reopened.", "ok");
    } catch (e) { return setStatus("evalStatus", e.message, "bad"); }
    render();
  };
  const line = (label, text) => text ? h("p", h("strong", `${label}: `), withCode(text)) : null;
  return h("div.card.assumption", { id: `assumption-${item.id}` },
    h("div.row", h("h4", item.title), saved ? pill(`${E.ANSWERS[saved.answer]?.done || saved.answer}, says ${saved.by}`, E.ANSWERS[saved.answer]?.kind) : pill("not checked", "warn")),
    line("Assumed", item.assumed), line("Why", item.why), line("If it's wrong", item.effect),
    item.see?.length ? h("div.sheet-chips", item.see.map(seeButton)) : null,
    h("textarea.wide", { rows: 1, "aria-label": `Note on: ${item.title}`, placeholder: "Note (needed to change it: what should it be?)", value: notes[item.id] ?? saved?.note ?? "", oninput: (e) => { notes[item.id] = e.target.value; } }),
    h("div.row", Object.entries(E.ANSWERS).map(([id, a]) => h("button.btn.small", { type: "button", "aria-pressed": String(saved?.answer === id), onclick: () => answer(id) }, a.label)),
      saved ? h("button.btn.small", { type: "button", onclick: () => answer(null, null) }, "Reopen") : null));
}

// ---------- grades: what the answers and the keys come to so far ----------
// Worked out on the page from the readings and the keys as they stand. The switch only
// changes how they are shown: nothing is saved.
function renderGrades(body) {
  const { sheets, keys } = st.a, { best, outOf, pass, note } = E.gradingOf(keys);
  st.marking ||= Object.keys(E.MARKING)[0];
  const byRule = E.gradesByRule(sheets, keys, sheetReview(), keyReview()), result = byRule[st.marking], { students, unmatched } = result, s = E.gradeSummary(result, outOf);
  const rules = Object.keys(byRule), gradeOf = Object.fromEntries(rules.map((r) => [r, new Map(byRule[r].students.map((x) => [x.id, x]))]));
  const total = Object.keys(keys.questions).length, plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const sheetLink = (id) => h("button.btn.small", { type: "button", onclick: () => { st.tab = "sheets"; openSheet(id); } }, id);
  const unsureSheets = students.filter((x) => !x.confirmed).length;
  const allKeys = E.keyIds(keys), unsureKeys = allKeys.filter((id) => !E.keyOf(keys, id, keyReview()).by).length;
  const stat = (value, label) => h("div.stat", h("strong", String(value)), label);
  const share = (n) => s.n ? ` (${Math.round(100 * n / s.n)}%)` : "";
  body.append(
    h("div.row.key-views", { role: "group", "aria-label": "How questions are marked" }, Object.entries(E.MARKING).map(([id, m]) =>
      h("button.btn.small", { type: "button", "aria-pressed": String(id === st.marking), onclick: () => { st.marking = id; render(); } }, m.label)),
      h("button.btn.small", { type: "button", style: "margin-left:auto", onclick: () => saveText(`${st.asg}-grades.csv`, E.gradesCsv(sheets, keys, sheetReview(), keyReview())) }, "Download CSV")),
    h("p.hint", E.MARKING[st.marking].hint, " ", best < total ? `Each student's best ${best} of ${total} questions count, for ${outOf}.` : `All ${total} questions count, for ${outOf}.`, ` ${pass} or more passes.`),
    note ? h("p.hint", note) : "",
    openAssumptionCount() ? h("p.card.sheet-note", pill("To check", "warn"), ` These grades rest on ${plural(openAssumptionCount(), "assumption", "assumptions")} nobody has checked. `,
      h("button.btn.small", { type: "button", onclick: () => go("assumptions") }, "See them")) : "",
    unsureSheets || unsureKeys ? h("p.card.sheet-note", pill("Provisional", "warn"), " ",
      [unsureSheets && `${plural(unsureSheets, "graded sheet is", "graded sheets are")} not confirmed`, unsureKeys && `${unsureKeys} of ${allKeys.length} keys are not confirmed`].filter(Boolean).join("; "), ".") : "",
    unmatched.length ? h("div.card.sheet-note", pill(`${unmatched.length} not graded`, "warn"), " The number on these sheets is in no group: ",
      h("div.sheet-chips", unmatched.map((u) => h("span", `${u.number || "no number"} `, sheetLink(u.id))))) : "",
    h("div.stats.grade-stats", stat(s.pass, `pass${share(s.pass)}`), stat(s.fail, `fail${share(s.fail)}`), stat(s.mean.toFixed(1), "mean"), stat(s.median.toFixed(1), "median")),
    gradeHistogram(s, pass),
    groupBars(s.groups),
    h("div.card", h("strong", "Every way of marking"),
      h("div.table-scroll", h("table.compare.plain", h("thead", h("tr", ["", "Pass", "Fail", "Mean", "Median"].map((x) => h("th", x)))),
        h("tbody", rules.map((r) => { const t = E.gradeSummary(byRule[r], outOf); return h("tr", h("td", E.MARKING[r].label), [t.pass, t.fail, t.mean.toFixed(1), t.median.toFixed(1)].map((x) => h("td", String(x)))); }))))),
    questionsCard(E.questionStats(result, keys), keys),
    h("details.card", { "data-key": "grades-table" }, h("summary", h("strong", "Every student")),
      h("div.table-scroll", h("table.compare", h("thead", h("tr", ["Number", "Group", ...rules.map((r) => E.MARKING[r].label), "Sheet"].map((x) => h("th", x)))),
        h("tbody", [...students].sort((x, y) => y.grade - x.grade).map((x) => h("tr", h("td", x.number), h("td", groupNo(x.group)),
          rules.map((r) => { const g = gradeOf[r].get(x.id); return h("td", g.grade.toFixed(2), g.pass ? "" : [" ", pill("fail", "bad")]); }), h("td", sheetLink(x.id), x.confirmed ? "" : [" ", pill("not confirmed", "warn")]))))))));
}

// Which questions tell students apart, under the marking rule that is chosen.
function questionsCard(stats, keys) {
  const percent = (x) => `${Math.round(100 * x)}%`, signed = (x) => x === null ? "–" : (x < 0 ? "−" : "") + Math.abs(x).toFixed(2);
  return h("details.card", { "data-key": "question-stats" }, h("summary", h("strong", "Questions")),
    h("p.hint", `Marked with "${E.MARKING[st.marking].label}". "Separates" says whether students who do well on the rest of the test also do well on this question: from −1 to 1, near 0 it says nothing about them, and 0.3 or more is usually called good. With about 100 students it can be off by 0.2 either way, so take it as a rough guide. A question that doesn't separate may have a wrong key: check that first.`),
    h("div.table-scroll", h("table.compare.plain", h("thead", h("tr", ["Question", "Fully right", "Average credit", "Separates", ""].map((x) => h("th", x)))),
      h("tbody", stats.map((q) => h("tr", h("td", { title: keys.questions[q.id].text || "" }, q.id.toUpperCase()), h("td", percent(q.full)), h("td", q.mean.toFixed(2)), h("td", signed(q.separates)),
        h("td", q.flags.flatMap((f) => [pill(f.label, f.tone), " "]))))))));
}

// A column per whole grade; a grade is in the column it rounds to.
function gradeHistogram({ bins, n }, pass) {
  const most = Math.max(1, ...bins.map((b) => b.length));
  return h("figure.card.grade-chart", h("figcaption", h("strong", "Students by grade"), " ", h("span.hint", `${n} students, grades rounded`)),
    h("div.grade-legend.hint", h("span.fail", "fail"), h("span.pass", "pass")),
    h("div.grade-cols", { role: "list" }, bins.map((b, grade) => h("div.grade-col", { role: "listitem", tabindex: "0", "aria-label": `Grade ${grade}: ${b.length} students`,
      "data-tip": `Grade ${grade}: ${b.length} ${b.length === 1 ? "student" : "students"}`, style: `--h:${b.length / most}` },
      h("span.count", b.length ? String(b.length) : ""),
      h(`span.column.${grade >= pass ? "pass" : "fail"}`),
      h("span.tick", String(grade))))));
}

function groupBars(groups) {
  const total = Object.values(groups).reduce((x, y) => x + y, 0);
  const rows = { all: "Everyone passes", some: "Some pass", none: "Nobody passes" };
  return h("figure.card.grade-chart", h("figcaption", h("strong", "Groups"), " ", h("span.hint", `${total} groups, counting the members with a graded sheet`)),
    h("ul.bars", Object.entries(rows).map(([k, label]) => h("li", h("span.name", label), h("span.bar", { style: `--w:${total ? 100 * groups[k] / total : 0}%` }), h("span.n", String(groups[k]))))));
}

// ---------- answer sheets: check what the scripts read off each scanned test ----------
// Each row (the student number, then every question) beside its cut-out of the page,
// the doubtful ones first; the grader fixes what was misread and confirms the sheet.
// The images are aligned to one blank sheet, so the layout's boxes fit every page.
const sheetIds = () => E.sheetIds(st.a.sheets);
const sheetReview = () => st.a.sheetReview.data;
const sheetLetters = () => [...(st.a.sheets.layout.letters || "ABCDE")];
const MARGIN = { x: 70, y: 6 };   // page pixels shown around each cut-out (a row is 45 tall)

function renderSheets(body) {
  const ids = sheetIds(), done = ids.filter((id) => sheetReview().sheets?.[id]);
  if (!ids.includes(st.sheet)) st.sheet = E.nextSheet(st.a.sheets, sheetReview(), { by: ctx.login }) || ids[0];
  body.append(h("p.hint", "Each sheet as the scripts read it, beside the scan. Rows the scripts were unsure of come first. Fix what was misread, then confirm the sheet; what you change is kept apart from the reading."),
    h("div.row", h("strong", `${done.length} of ${ids.length} confirmed`),
      h("button.btn.small", { type: "button", onclick: () => saveText(`${st.asg}-answers.csv`, E.sheetsCsv(st.a.sheets, sheetReview())) }, "Download CSV")),
    ...sheetNotes(),
    crosscheckCard(),
    h("div.sheet-chips", ids.map((id) => {
      const rows = E.sheetRows(st.a.sheets, id, sheetReview()), r = sheetReview().sheets?.[id];
      const doubts = rows.filter((x) => x.doubts.length).length, wrong = numberProblems(id, rows.find((x) => x.id === "number").value).length;
      return h("button.btn.small", { type: "button", "aria-pressed": String(id === st.sheet), onclick: () => openSheet(id) },
        id, " ", wrong ? [pill("⚠ number", "bad"), " "] : null, r ? pill("✓", "ok") : doubts ? pill(String(doubts), "warn") : null);
    })));
  if (st.sheet) body.append(sheetCard(st.sheet));
}

const openSheet = (id) => { st.sheet = id; render(); };
const numberProblems = (id, number) => E.numberProblems(st.a.sheets, id, number, sheetReview());

// What the staff still have to settle about the test itself (sheets.json `notes`).
const sheetNotes = () => (st.a.sheets.notes || []).map((n) => h("p.card.sheet-note", pill("To check", "warn"), " ", n));

// The sheets against the roster, from the numbers saved so far: what is left to sort out.
function crosscheckCard() {
  const { roster } = st.a.sheets, x = E.crosscheck(st.a.sheets, sheetReview());
  const link = (id) => h("button.btn.small", { type: "button", onclick: () => openSheet(id) }, id);
  const parts = [
    { n: x.outside.length, kind: "bad", label: "not in the roster", hint: "Sheets whose number is no student's: misread, or written wrong.",
      list: () => x.outside.map((o) => h("li", o.number || "no number", " ", link(o.id))) },
    { n: x.repeated.length, kind: "bad", label: "on several sheets", hint: "Numbers read on more than one sheet: at least one is wrong, or a page was scanned twice.",
      list: () => x.repeated.map((r) => h("li", r.number, " ", r.ids.flatMap((id) => [link(id), " "]))) },
    { n: x.missing.length, kind: "warn", label: "enrolled without a sheet", hint: "Absent from the test, unless their number was misread above.",
      list: () => x.missing.map((n) => h("li", n)) },
  ].filter((p) => p.n);
  return h("details.card.sheet-check", { "data-key": "crosscheck" },
    h("summary", h("strong", "Crosscheck"), " ", roster ? `${sheetIds().length} sheets, ${roster.length} students ` : "no roster to check against ",
      parts.length ? parts.flatMap((p) => [pill(`${p.n} ${p.label}`, p.kind), " "]) : roster ? pill("all match", "ok") : null),
    roster ? null : h("p.hint", "Export the sheets with --roster to check the numbers against the course's students."),
    parts.flatMap((p) => [h("p", h("strong", `${p.n} ${p.label}. `), h("span.hint", p.hint)), h("ul", p.list())]));
}

// What the grader set on a sheet and has not confirmed yet: {row id: value}.
const sheetEdits = (id) => (st.sheetEdits ||= {})[id] ||= {};

function sheetCard(id) {
  const s = st.a.sheets.sheets[id], layout = st.a.sheets.layout, review = sheetReview().sheets?.[id];
  const edits = sheetEdits(id);
  // `base`: the value saved before (the reading, or a confirmed correction).
  const rows = E.sheetRows(st.a.sheets, id, sheetReview()).map((r) => ({ ...r, base: r.value, value: r.id in edits ? edits[r.id] : r.value }));
  const url = sheetImage(s.image);
  // The box and some of the page around it, dimmed: students also write beside the bubbles.
  const crop = (box, dx = MARGIN.x, dy = MARGIN.y) => {
    const [pw, ph] = layout.page;
    const [x0, y0, x1, y1] = [Math.max(0, box[0] - dx), Math.max(0, box[1] - dy), Math.min(pw, box[2] + dx), Math.min(ph, box[3] + dy)];
    const w = x1 - x0, hh = y1 - y0, pc = (a, b) => `${a / b * 100}%`;
    const img = h("img", { alt: "" });
    img.style.cssText = `width:${pc(pw, w)};left:${pc(-x0, w)};top:${pc(-y0, hh)}`;
    url.then((u) => { img.src = u; }, () => { img.alt = "image not found"; });
    const focus = h("div.sheet-focus");
    focus.style.cssText = `left:${pc(box[0] - x0, w)};top:${pc(box[1] - y0, hh)};width:${pc(box[2] - box[0], w)};height:${pc(box[3] - box[1], hh)}`;
    const div = h("button.sheet-crop", { type: "button", title: "See the whole sheet", onclick: () => wholeSheet(id, box) }, img, focus);
    div.style.aspectRatio = `${w} / ${hh}`;
    div.style.width = `${Math.min(100, w / (layout.header[2] - layout.header[0] + 2 * MARGIN.x) * 100)}%`;   // one scale for every crop
    return div;
  };
  const set = (r, v) => { if (v === r.base) delete edits[r.id]; else edits[r.id] = v; render(); };
  const problems = (r, value = r.value) => r.id === "number" ? numberProblems(id, value) : [];
  // Students the number may be, one digit away and with no sheet: only offered, the scan decides.
  const near = (r) => problems(r).length ? E.nearNumbers(st.a.sheets, r.value, sheetReview()) : [];
  const row = (r) => h(`div.sheet-row${problems(r).length ? ".bad" : r.doubts.length ? ".doubt" : ""}`,
    h("div.sheet-label", h("strong", r.id === "number" ? "Number" : r.id.toUpperCase()), r.value !== r.read ? h("div.hint", `read: ${r.read || "blank"}`) : null),
    crop(r.box),
    h("div.sheet-edit", r.id === "number" ? numberEdit(r, set) : letterEdit(r, set),
      r.written ? writtenHint(r.written) : null,
      problems(r).map((p) => h("div.sheet-outside", { role: "alert" }, `⚠ ${p}`)),
      near(r).length ? h("div.hint", "One digit away, with no sheet: ", near(r).flatMap((n) => [h("button.btn.small", { type: "button", onclick: () => set(r, n) }, n), " "])) : null,
      h("div", r.doubts.map((d) => pill(d, "warn")), " ", r.id === "number" ? numberHint(r.number) : columnsHint(r.columns))));
  // Placed by the saved number, so the row stays put while it is being corrected.
  const flagged = (r) => r.doubts.length || problems(r, r.base).length || problems(r).length;
  const doubtful = rows.filter(flagged), sure = rows.filter((r) => !flagged(r));
  const confirm = async (by) => {
    setStatus("evalStatus", by ? `Confirming ${id}…` : `Reopening ${id}…`);
    try {
      st.a.sheetReview = await E.confirmSheet(st.io, st.asg, id, E.sheetCorrections(rows), by,
        `${by ? "Confirm" : "Reopen"} answer sheet ${id} of ${st.asg} by ${ctx.login}`);
      delete st.sheetEdits[id];
      if (by) st.sheet = E.nextSheet(st.a.sheets, sheetReview(), { from: id }) || id;
      setStatus("evalStatus", by ? `Confirmed ${id}.` : `Reopened ${id}.`, "ok");
    } catch (e) { setStatus("evalStatus", e.message, "bad"); }
    render();
  };
  return h("div.card.sheet",
    h("div.row", h("h3", id),
      review ? pill(`confirmed by ${review.by}`, "ok") : null,
      Object.keys(edits).length ? pill("unsaved changes", "warn") : null,
      h("button.btn.small", { type: "button", style: "margin-left:auto", onclick: () => wholeSheet(id) }, "Whole sheet")),
    h("div.sheet-row.head", h("div"), crop(layout.header, MARGIN.x, 0), h("div")),
    doubtful.map(row),
    doubtful.length && sure.length ? h("p.hint.sheet-divider", "Read without doubt") : null,
    sure.map(row),
    h("div.row",
      h("button.btn.primary", { type: "button", onclick: () => confirm(ctx.login) }, review ? "Confirm again" : "Confirm sheet"),
      review ? h("button.btn", { type: "button", onclick: () => confirm(null) }, "Reopen") : null));
}

// The whole page in a dialog, scrolled to a row's box if given, which is outlined.
function wholeSheet(id, box) {
  const { page } = st.a.sheets.layout, pc = (a, b) => `${a / b * 100}%`;
  const img = h("img", { alt: `Sheet ${id}` }), mark = box && h("div.sheet-mark");
  if (box) mark.style.cssText = `left:${pc(box[0], page[0])};top:${pc(box[1], page[1])};width:${pc(box[2] - box[0], page[0])};height:${pc(box[3] - box[1], page[1])}`;
  const whole = h("div.sheet-whole", img, mark);
  whole.style.aspectRatio = `${page[0]} / ${page[1]}`;
  sheetImage(st.a.sheets.sheets[id].image).then((u) => { img.src = u; }, (e) => { whole.replaceChildren(h("p.hint", `Couldn't read the page: ${e.message}`)); });
  dialog(id, whole);
  mark?.scrollIntoView({ block: "center" });
}

// A question's answer: letters toggled on and off (none is blank, several are kept as read).
function letterEdit(r, set, letters = sheetLetters()) {
  return h("div.sheet-letters", letters.map((l) => h("button.btn.small", { type: "button", "aria-pressed": String(r.value.includes(l)),
    onclick: () => set(r, letters.filter((x) => x === l ? !r.value.includes(l) : r.value.includes(x)).join("")) }, l)));
}
// What the student wrote beside the bubbles, and the letters the reading takes from it.
function writtenHint({ text, adds, note }) {
  return h("div.sheet-written", h("span.hint", "written: "), h("q", text),
    h("span.hint", adds ? ` marks ${[...adds].join(", ")}` : " marks nothing"), note ? h("div.hint", note) : null);
}
function columnsHint(columns) {
  const names = st.a.sheets.layout.columns;
  const marked = columns.map((c, i) => c && `${names[i]}: ${c}`).filter(Boolean);
  return marked.length > 1 ? h("span.hint", marked.join(" · ")) : null;
}
function numberEdit(r, set) {
  return h("input.sheet-number", { value: r.value, inputMode: "numeric", "aria-label": "Student number",
    onchange: (e) => set(r, e.target.value.trim()) });
}
function numberHint(n) {
  const conf = n.confidence?.length ? ` (${n.confidence.map((c) => c == null ? "?" : Math.round(c * 100) + "%").join(" ")})` : "";
  return h("span.hint", `bubbles: ${/\d/.test(n.bubbles || "") ? n.bubbles : "none"} · handwriting: ${n.handwritten || "unread"}${conf}`);
}

// A page image, kept in this browser by its blob (a new export is a new blob).
function sheetImage(file) {
  const sha = st.a.sheetImages[file];
  if (!sha) return Promise.reject(new Error(`${file} is not in ${E.sheetsDir(st.asg)}`));
  return st.pdf[`sheet:${sha}`] ||= kept(`${ctx.org}/sheetimg:${sha}`, () => ghRaw(ctx.token, `/repos/${ctx.org}/${E.EVAL_REPO}/contents/${encodeURI(`${E.sheetsDir(st.asg)}/${file}`)}`))
    .then((buf) => URL.createObjectURL(new Blob([buf], { type: "image/jpeg" })));
}

function saveText(name, text) {
  const a = h("a", { href: URL.createObjectURL(new Blob([text], { type: "text/csv" })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- tasks: claim a group, so no one else grades it ----------
const claimOf = (name) => st.a.claims.data.claims?.[name] || null;
const mineToGrade = (name) => claimOf(name)?.by === ctx.login;

function renderTasks(body) {
  const names = groupsOfProject();
  if (!names.length) return body.append(h("p.hint", "No group has findings yet. Claude writes them to groups/<group>.json (see AI.md)."));
  body.append(h("p.hint", `Claim a group before grading it. A claim covers every part of ${E.claimScope(st.asg)}, so one teacher grades the whole group; it is a commit in the evaluation repository, so the other teachers see it. Then read its report, then go through the items.`));
  const parts = partNames();
  // One cell per part: its progress, and the button to grade (or view) it.
  const partCell = (n, part, mine) => {
    const a = st.parts[part], g = a.groups[n];
    if (!g) return h("td", a.undelivered.includes(n) ? notDelivered() : h("span.hint", "no findings"));
    const p = E.progress(a, g), read = staffOf(g).report_read_by.includes(ctx.login);
    return h("td", h("div", h(mine ? "button.btn.small.go" : "button.btn.small", { type: "button", onclick: () => selectPart(part, { group: n, tab: "group" }) },
      `${mine ? "Grade" : "View"} ${partLabel(part)}`)), h("span.hint", `${p.judged}/${p.total} judged${read ? "" : " · report not read"}`), usageSum(g, true));
  };
  const row = (n) => {
    const c = claimOf(n), mine = c?.by === ctx.login;
    return h("tr",
      h("td", h("strong", n)),
      h("td", h("div", c ? (mine ? pill("yours", "ok") : pill(`claimed by ${c.by}`, "warn")) : pill("unclaimed", "")),
        !c ? h("button.btn.small.primary", { type: "button", onclick: () => claim(n, true) }, "Claim")
          : mine ? h("button.btn.small", { type: "button", onclick: () => claim(n, false) }, "Release") : null),
      parts.map((part) => partCell(n, part, mine)));
  };
  body.append(h("table.compare", h("thead", h("tr", h("th", "Group"), h("th", "Claim"), parts.map((p) => h("th", partLabel(p))))),
    h("tbody", names.map(row))));
}

async function claim(name, take) {
  setStatus("evalStatus", take ? `Claiming ${name}…` : `Releasing ${name}…`);
  try {
    const claims = await E.setClaim(st.io, st.asg, name, take ? ctx.login : null,
      `${take ? "Claim" : "Release"} ${name} in ${E.claimScope(st.asg)} by ${ctx.login}`);
    for (const a of Object.values(st.parts)) a.claims = claims;
    setStatus("evalStatus", take ? `${name} is yours.` : `Released ${name}.`, "ok");
  } catch (e) {
    setStatus("evalStatus", e.message, "bad");
    const claims = await E.loadAssignment(st.io, st.asg).then((a) => a.claims).catch(() => null);
    if (claims) for (const a of Object.values(st.parts)) a.claims = claims;
  }
  render();
}

function openGroup(name) {
  if (name !== st.group && dirty() && !confirm("You have unsaved changes for this group. Leave them?")) return;
  if (name !== st.group) st.touched = fresh();
  st.group = name;
  st.tab = "group";
  render();
}
const switchGroup = openGroup;

// ---------- one group: first the report, then the items ----------
// The group's staff fields, filled in where missing - always the same object, so
// what one control changes the others see.
function staffOf(g) {
  const staff = (g.data.staff ||= {});
  for (const [k, v] of Object.entries(E.emptyStaff())) if (!(k in staff)) staff[k] = v;
  return staff;
}
function readReport(g) { return staffOf(g).report_read_by.includes(ctx.login); }
// Claude's findings stay hidden from each teacher until they ask, at the end of
// the group, so their own judgement comes first (staff.ai_seen records when).
function seesAI(g) { return st.debugAI || !!staffOf(g).ai_seen[ctx.login]; }

function renderGroup(body) {
  const g = st.a.groups[st.group];
  const d = g.data, staff = staffOf(g);
  const read = readReport(g);
  const c = claimOf(st.group);
  const canSave = mineToGrade(st.group);

  body.append(h("div.row",
    h("button.btn.small", { type: "button", onclick: () => go("tasks") }, "← Tasks")));
  if (!canSave) body.append(h("p.card.warn", c ? `${c.by} is grading this group: you can look, not save.` : "Nobody has claimed this group. ",
    !c ? h("button.btn.small.primary", { type: "button", onclick: () => claim(st.group, true) }, "Claim it") : null));

  const rp = d.report || {};
  body.append(fold("head", `Repository: ${d.repo}`, () => h("div.eval-head",
    h("p", h("a", { href: `https://github.com/${ctx.org}/${d.repo}/tree/${d.commit}`, target: "_blank", rel: "noopener" }, d.repo),
      " at ", h("code", (d.commit || "?").slice(0, 7)), ` (${d.commit_date || "?"}, ${d.commit_rule || ""})`),
    rp.commit_point ? h("p", "The report states commit ", h("code", rp.commit_point), " ",
      rp.commit_point_found ? pill("exists", "ok") : pill("not in the repo", "bad")) : null)));

  // Step 1: the report, with the teacher's own notes. Nothing else until it's read.
  body.append(reportCard(g, read));
  if (!read && !st.debugAI) {
    body.append(h("p", h("button.btn.primary", { type: "button", onclick: () => {
      staff.report_read_by = [...new Set([...staff.report_read_by, ctx.login])];
      if (canSave) save();
      render();
    } }, "I've read the report: go to the items"),
    h("span.hint", " The students' answers come after, and Claude's findings only at the very end, when you ask: your first reading is yours.")));
    body.append(saveRow(canSave));
    return;
  }

  // Step 2: the items, each with its evidence.
  body.append(fold("students", ["Students' answer ", g.students ? pill("answered", "ok") : pill("not answered", "warn")], () =>
    h("p", "Students: ", g.students
      ? [h("a", { href: g.students.url, target: "_blank", rel: "noopener" }, "their answer"), ` by ${g.students.by}, ${g.students.at.slice(0, 10)}`,
        g.students.count > 1 ? ` (latest of ${g.students.count})` : "",
        g.students.answers.notes?.answer ? h("blockquote.sub", g.students.answers.notes.answer) : null]
      : pill("not answered", "warn"))));

  for (const item of st.a.checklist.items) body.append(itemCard(g, item));

  body.append(h("div.card",
    h("h3", "Overall"),
    h("label", "Comment", h("textarea.wide", { rows: 4, value: staff.comments.overall || "",
      oninput: (e) => { staff.comments.overall = e.target.value; st.touched.comments.add("overall"); } })),
    (st.a.checklist.notes || []).map((n) => h("label", n.text, " ", h("span.hint", "(not scored)"), h("textarea.wide", { rows: 2, value: staff.comments[n.id] || "",
      oninput: (e) => { staff.comments[n.id] = e.target.value; st.touched.comments.add(n.id); } }))),
    h("label", "Grade ", h("input", { type: "number", step: "0.1", value: staff.grade ?? "",
      oninput: (e) => { staff.grade = e.target.value === "" ? null : Number(e.target.value); st.touched.grade = true; } })),
    tagSummary(g)));
  body.append(claudeCard(g, canSave));
  body.append(saveRow(canSave));
}

// Step 3, once the teacher has judged: what Claude said, on request.
function claudeCard(g, canSave) {
  const d = g.data, staff = staffOf(g);
  const items = st.a.checklist.items, judged = items.filter((i) => staff.items[i.id]?.verdict).length;
  if (!seesAI(g)) {
    return fold("claude", "What Claude said", () => [
      h("p.hint", `Claude's finding for each item, and its opinion of how much of this part AI wrote, are hidden until you ask, so they don't steer your judgement. You've judged ${judged} of ${items.length} items. Once shown they stay shown for you, and the group's file records when you opened them.`),
      h("button.btn", { type: "button", onclick: () => {
        if (judged < items.length && !confirm(`You've judged ${judged} of ${items.length} items. Show Claude's findings anyway?`)) return;
        staff.ai_seen[ctx.login] = { at: now(), judged, of: items.length };
        st.touched.aiSeen = ctx.login;
        if (canSave) save();
        render();
        setTimeout(() => $("claude-said")?.scrollIntoView());
      } }, "Show what Claude said")]);
  }
  const seen = staff.ai_seen[ctx.login];
  return h("div.card", { id: "claude-said" }, h("h3", "What Claude said"),
    h("p.hint", seen
      ? `You opened these ${seen.at ? `on ${seen.at.slice(0, 16).replace("T", " ")} ` : ""}after judging ${seen.judged ?? "?"} of ${seen.of ?? items.length} items. Each item above now shows Claude's finding beside yours.`
      : `Shown by "Debugging: show Claude's findings"; the group's file does not record that you saw them.`),
    usageView(g),
    notesView(d.ai?.notes),
    d.ai?.unclaimed?.length ? h("details", h("summary", `Experiment code the report never mentions (${d.ai.unclaimed.length})`),
      h("ul", d.ai.unclaimed.map((p) => h("li", pointer(d, p, false))))) : null);
}

// Claude's opinion of their use of AI (`ai.usage`), one row per aspect (E.USAGE_ASPECTS).
// A sign points at code, a page of the report, a commit, or their code or report beside
// another group's: a new kind is one entry in SIGNS (the first whose field a sign has).
const SIGNS = [
  { has: "other", show: (g, s, a) => h("div", pointer(g.data, s, false),
    h("p.hint", "Alike: ", h("a", { title: a.alike?.[s.other.group]?.why || "", href: blob(s.other.repo, s.other.commit, s.other.path, s.other.start, s.other.end), target: "_blank", rel: "noopener" },
      h("code", `${s.other.group}: ${s.other.path}:${s.other.start}-${s.other.end}`)))) },
  { has: "path", show: (g, s) => pointer(g.data, s, false) },
  { has: "said", show: (g, s) => h("div", SHOW.report(g, {}, { report: [s] })[0],
    h("p.hint", "Also in ", h("a", { href: blob(s.said.repo, s.said.commit, s.said.path), target: "_blank", rel: "noopener" },
      `${s.said.group}'s report (p. ${s.said.page})`), `: “${s.said.quote}”`)) },
  { has: "page", show: (g, s) => SHOW.report(g, {}, { report: [s] })[0] },
  { has: "commit", show: (g, s) => h("p", h("a", { href: `https://github.com/${ctx.org}/${g.data.repo}/commit/${s.commit}`, target: "_blank", rel: "noopener" },
    h("code", s.commit.slice(0, 7))), s.note ? ` — ${s.note}` : "") },
];
// A piece of theirs beside the other group's (a copied comment, a markdown sentence), or
// null: each side's lines around it, the piece marked, in two columns.
const AROUND = 4;
function pair(g, s) {
  if (!s.other) return null;
  const col = (d, p, who) => {
    const body = h("pre.eval-snippet", "Loading…"), end = p.end || p.start;
    fileAt(d.repo, d.commit, p.path).then((text) => {
      if (text == null) throw new Error("not in the repository at this commit");
      const lines = text.split("\n"), lo = Math.max(1, p.start - AROUND), hi = Math.min(lines.length, end + AROUND), w = String(hi).length;
      body.replaceChildren(...lines.slice(lo - 1, hi).map((t, i) =>
        h(`span${lo + i >= p.start && lo + i <= end ? ".eval-mark" : ""}`, `${String(lo + i).padStart(w)}  ${t}\n`)));
    }).catch((e) => { body.textContent = `Couldn't read it: ${e.message}`; });
    return h("div", h("p.hint", `${who} `, h("a", { href: blob(d.repo, d.commit, p.path, p.start, end), target: "_blank", rel: "noopener" }, h("code", `${p.path}:${p.start}`))), body);
  };
  return h("div.eval-pair", s.note ? h("p.hint", s.note) : null,
    h("div.eval-pair-cols", col(g.data, s, "Theirs:"), col(s.other, s.other, `${s.other.group}:`)));
}
// A <details> whose content is made (and fetched) the first time it opens.
function lazy(label, make) {
  const det = h("details", h("summary", label));
  det.addEventListener("toggle", () => { if (det.open && det.children.length === 1) det.append(...make()); });
  return det;
}
// A card folded to one line (`head`) until opened, its content made the first time;
// whether it's open is kept by `key` (restoreDetails).
function fold(key, head, make, { open = false } = {}) {
  const det = h("details.card.fold", h("summary", head));
  det.dataset.key = key;
  const fill = () => { if (det.open && det.children.length === 1) det.append(...[make()].flat().filter(Boolean)); };
  det.open = open;
  fill();
  det.addEventListener("toggle", fill);
  return det;
}
const usagePill = ({ levels }, a) => {
  const v = levels[a?.level] || { label: a?.level || "—", kind: "" };
  return pill(v.label, v.kind);
};
// A reason, with each group it compares them with (`alike`) clickable: hovering
// says what is alike, clicking shows both side by side.
function withWhy(g, text, alike, aspect) {
  const names = Object.keys(alike || {}).sort((a, b) => b.length - a.length);  // ai-lab3-web before ai-lab3
  if (!names.length) return text;
  const at = new RegExp(`(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`);
  return text.split(at).map((part) => alike[part]
    ? h("button.linkish.eval-why", { type: "button", title: alike[part].why, onclick: () => compareView(g, part, alike[part], aspect) }, part)
    : part);
}
// A button for a step that needs a second thought: the first click turns it
// red with `again` on it, a second click within a few seconds does it; moving
// away or waiting puts it back.
function twice(label, again, act, attrs = {}) {
  let timer;
  const reset = () => { clearTimeout(timer); b.classList.remove("armed"); b.textContent = label; };
  const b = h("button.btn.small", { type: "button", ...attrs, onblur: reset, onclick: () => {
    if (!b.classList.contains("armed")) { b.classList.add("armed"); b.textContent = again; timer = setTimeout(reset, 4000); return; }
    reset(); act();
  } }, label);
  return b;
}
// A matching stretch a teacher dismissed as clean (staff.dismissed), by aspect,
// the other side and where it starts in their code.
const stretchKey = (aspect, other, m) => `${aspect}:${other}:${m.path}:${m.start}`;
const dismissedBy = (g, key) => staffOf(g).dismissed[key];
// Their code beside another group's, one matching stretch at a time, lined up
// like a diff: lines that are the same in both are highlighted, unless there's
// nothing to them (blank, or only brackets and punctuation). A teacher can
// dismiss a stretch as clean: it folds to one line here (with an undo) and
// leaves the evidence. A stretch with no line the same, only alike in shape
// (every name changed), has nothing to point at and isn't shown.
function compareView(g, other, x, aspect) {
  const norm = (t) => t.trim().replace(/\s+/g, " ");
  const canSave = mineToGrade(st.group);
  const mark = async (m, el, on) => {
    const key = stretchKey(aspect, other, m), dismissed = staffOf(g).dismissed;
    if (on) dismissed[key] = { by: ctx.login, at: now() }; else delete dismissed[key];
    st.touched.dismissed.add(key);
    save().then(render);
    el.replaceWith(await show(m));
  };
  const gone = (m) => {
    const el = h("p.hint", `${m.path}:${m.start}-${m.end}: dismissed as clean by ${dismissedBy(g, stretchKey(aspect, other, m)).by}. `,
      h("button.btn.small", { type: "button", disabled: !canSave, onclick: () => mark(m, el, false) }, "Undo"));
    return el;
  };
  const side = (n, t) => [h("td.eval-cmp-n", n ?? ""), h("td.eval-cmp-t", t ?? "")];
  const stretch = async (m) => {
    const [mine, theirs] = await Promise.all([fileAt(g.data.repo, g.data.commit, m.path), fileAt(x.repo, x.commit, m.other.path)]);
    const A = (mine || "").split("\n").slice(m.start - 1, m.end), B = (theirs || "").split("\n").slice(m.other.start - 1, m.other.end);
    // Token by token, names matched as JPlag would; lines paired by what they say once renamed.
    const d = E.tokenDiff(A.join("\n"), B.join("\n"));
    const byLine = (lines, ts) => lines.map((_, i) => ts.filter((t) => t.line === i));
    const LA = byLine(A, d.a), LB = byLine(B, d.b);
    // Their side's names as ours, so a line differing only by them pairs up.
    const KA = LA.map((ts) => ts.map((t) => t.t).join(" ")), KB = LB.map((ts) => ts.map((t) => t.mark === "renamed" ? t.with.t : t.t).join(" "));
    const starts = (lines) => lines.reduce((o, l, i) => (o.push(i ? o[i - 1] + lines[i - 1].length + 1 : 0), o), []);
    const SA = starts(A), SB = starts(B);
    // A line's text with its marked tokens wrapped.
    const marked = (text, ts, from) => {
      const out = [];
      let at = 0;
      for (const t of ts.filter((t) => t.mark)) {
        const i = t.at - from;
        out.push(text.slice(at, i), h(`span.eval-tok-${t.mark}`, { title: t.mark === "renamed" ? `${t.with.t} on the other side` : "" }, text.slice(i, i + t.t.length)));
        at = i + t.t.length;
      }
      out.push(text.slice(at));
      return out;
    };
    const rows = [];
    let i = 0, j = 0, left = [], right = [];
    const flush = () => {
      for (let k = 0; k < Math.max(left.length, right.length); k++) rows.push({ same: false, a: left[k], b: right[k] });
      left = []; right = [];
    };
    const at = (lines, L, S, k, n0) => [n0 + k, marked(lines[k], L[k], S[k])];
    for (const dd of E.lineDiff(KA, KB)) {
      if (dd.op === " ") { flush(); rows.push({ same: !!KA[i], a: at(A, LA, SA, i++, m.start), b: at(B, LB, SB, j++, m.other.start) }); }
      else if (dd.op === "-") left.push(at(A, LA, SA, i++, m.start));
      else right.push(at(B, LB, SB, j++, m.other.start));
    }
    flush();
    if (!d.same && !d.renamed) return null;
    const el = h("div.eval-cmp-stretch",
      h("p", h("a", { href: blob(g.data.repo, g.data.commit, m.path, m.start, m.end), target: "_blank", rel: "noopener" }, h("code", `${m.path}:${m.start}-${m.end}`)),
        " ↔ ", h("a", { href: blob(x.repo, x.commit, m.other.path, m.other.start, m.other.end), target: "_blank", rel: "noopener" },
          h("code", `${m.other.path}:${m.other.start}-${m.other.end}`)),
        h("span.hint", ` · ${Math.round(100 * (d.same + d.renamed) / d.of)}% of the tokens the same once names are matched, ${Math.round(100 * d.same / d.of)}% as written `),
        twice("Dismiss as clean", "Click again to dismiss", () => mark(m, el, true), { disabled: !canSave, title: canSave ? "" : "Claim the group to dismiss" })),
      h("table.eval-cmp", h("tbody", rows.map((r) => h(`tr${r.same ? ".eval-cmp-same" : ""}`, side(...(r.a || [])), side(...(r.b || [])))))));
    return el;
  };
  const show = (m) => dismissedBy(g, stretchKey(aspect, other, m)) ? gone(m) : stretch(m);
  const list = h("div", "Loading…");
  dialog(`${g.data.group || st.group} ↔ ${other}`,
    h("p", x.why),
    h("p.hint", h("span.eval-tok-same", "Highlighted"), " tokens are the same in both, ", h("span.eval-tok-renamed", "underlined"),
      " ones are names changed the same way throughout (hover for the other side's). Comments count word by word. Left is theirs, right is ", other, "'s."),
    list);
  const ms = [...(x.matches || [])].sort((p, q) => p.path.localeCompare(q.path) || p.start - q.start);
  Promise.all(ms.map((m) => Promise.resolve(show(m)).catch((e) => h("p.hint", `${m.path}:${m.start}-${m.end}: couldn't read it (${e.message})`))))
    .then((els) => {
      const shown = els.filter(Boolean), hidden = els.length - shown.length;
      list.replaceChildren(...(shown.length ? shown : [h("p.hint", "No stretch with a line the same to show.")]),
        ...(hidden && shown.length ? [h("p.hint", `${hidden} more stretch${hidden > 1 ? "es" : ""} alike only in shape (no token the same) not shown.`)] : []));
    });
}
// An aspect in one sentence: its `summary`, or for findings written before there was
// one, the start of its first reason (up to the first colon, semicolon or bracket).
function gist(a) {
  if (a.summary) return a.summary;
  const r = (a.reasons || [])[0];
  if (!r) return null;
  const head = r.split(/:\s|;\s|\s\(/)[0];
  return head.split(/\s+/).length >= 3 ? head + "." : r.split(/\s+/).slice(0, 15).join(" ") + (r.split(/\s+/).length > 15 ? " …" : "");
}
function usageView(g) {
  const u = g.data.ai?.usage;
  if (!u) return null;
  return h("div.eval-usage", h("h4", "Their use of AI"),
    u.summary ? h("p", u.summary) : null,
    u.declared?.quote ? h("p", "What they say about it: ", SHOW.report(g, {}, { report: [u.declared] })[0])
      : u.declared === null ? h("p.hint", "Their report doesn't mention AI.") : null,
    E.USAGE_ASPECTS.filter(({ id }) => u[id]).map((asp) => {
      const a = u[asp.id];
      const sign = (s) => SIGNS.find((k) => s[k.has])?.show(g, s, a) || h("p.hint", JSON.stringify(s));
      const signs = (a.signs || []).filter((s) => !(s.other && dismissedBy(g, stretchKey(asp.id, s.other.group, s))));
      return h("div.eval-usage-aspect", h("p", h("strong", asp.label), " ", usagePill(asp, a), a.confidence ? h("span.hint", ` ${a.confidence} confidence`) : null),
        gist(a) ? h("p", gist(a)) : null,
        a.reasons?.length || signs.length ? h("details", h("summary", "Show details"),
          h("ul", (a.reasons || []).map((r, i) => h("li", withWhy(g, r, a.alike, asp.id),
            // The pieces behind a reason (copied comments, report sentences), each with the other group's.
            a.evidence?.[i]?.length ? lazy(`Show them side by side (${a.evidence[i].length})`, () => a.evidence[i].map((s) => pair(g, s) || sign(s))) : null))),
          signs.length ? h("details", h("summary", `Evidence (${signs.length})`), signs.map(sign)) : null) : null);
    }),
    questionsView(E.USAGE_ASPECTS.filter(({ id }) => u[id]?.ask).map(({ id, label }) => [label, u[id].ask])));
}
// What to ask the group in person, one per aspect that has a question.
function questionsView(qs) {
  return qs.length ? h("div.eval-usage-aspect", h("p", h("strong", "Questions for discussion")),
    h("ul", qs.map(([label, q]) => h("li", h("span.hint", `${label}: `), q)))) : null;
}
// Claude's notes for the grader: a list of points (an older file may have one paragraph).
function notesView(notes) {
  if (!notes?.length) return null;
  return h("div", h("h4", "Notes for the grader"), Array.isArray(notes) ? h("ul", notes.map((n) => h("li", n))) : h("p", notes));
}

// Save, at the bottom: after the grading, not before it.
function saveRow(canSave) {
  const next = nextPart();
  return h("div.row", canSave ? h("button.btn.primary", { type: "button", onclick: save }, "Save") : null, h("span.status", { id: "evalSaveStatus" }),
    next ? h("button.btn", { type: "button", style: "margin-left:auto", onclick: () => selectPart(next) && scrollTo(0, 0) }, `Next: ${partLabel(next)} →`) : null);
}
// The next assignment of the same project (project1_part1 → project1_part2), if any.
function nextPart() {
  const names = partNames();
  return names.slice(names.indexOf(st.asg) + 1).find((n) => st.parts[n].groups[st.group]) || null;
}

// The report, shown here (GitHub's PDF viewer is poor), beside the notes.
function reportCard(g, read) {
  const d = g.data, staff = staffOf(g), rp = d.report || {};
  const notes = h("textarea.eval-notes", { placeholder: "Your notes while reading (only you write here; saved with the group)",
    value: staff.report_notes[ctx.login] || "",
    oninput: (e) => { staff.report_notes[ctx.login] = e.target.value; st.touched.notes = ctx.login; } });
  const others = Object.entries(staff.report_notes).filter(([who, t]) => who !== ctx.login && t);
  const side = h("div.eval-notes-col", h("strong", "Notes"), notes,
    others.map(([who, t]) => h("details", h("summary", `${who}'s notes`), h("p.sub", t))));
  const view = h("div.eval-pdf");
  if (!rp.path) view.append(pill("No report found", "bad"));
  else if (!PDF.test(rp.path)) view.append(...otherReport(d));
  else {
    view.append(h("p.hint", "Loading the report…"));
    const pages = h("div");
    reportDoc(d).then((doc) => {
      view.replaceChildren(pages, h("p.hint", h("a", { href: blob(d.repo, d.commit, rp.path), target: "_blank", rel: "noopener" }, rp.path), " on GitHub"));
      return showDoc(pages, doc);
    }).catch((e) => view.replaceChildren(pill(`Couldn't load ${rp.path}: ${e.message}`, "bad")));
  }
  const inner = h("div.eval-report", view, side);
  return read ? h("details.card", { open: true }, h("summary", "Report and notes"), inner) : h("div.card", h("h3", "Read the report"), inner);
}

// A report that isn't a PDF: text (markdown, LaTeX) shown as it is; anything else (.docx) linked.
const PDF = /\.pdf$/i, TEXT_REPORT = /\.(md|markdown|tex|txt)$/i;
function otherReport(d) {
  const rp = d.report, link = h("p.hint", h("a", { href: blob(d.repo, d.commit, rp.path), target: "_blank", rel: "noopener" }, rp.path), " on GitHub");
  if (!TEXT_REPORT.test(rp.path)) return [h("p", pill(`The report is a .${rp.path.split(".").pop()} file, which can't be shown here: open it on GitHub.`, "warn")), link];
  const pre = h("pre.eval-report-text", "Loading the report…");
  fileAt(d.repo, d.commit, rp.path).then((t) => { pre.textContent = t ?? "Not in the repository at this commit."; })
    .catch((e) => { pre.textContent = `Couldn't load it: ${e.message}`; });
  return [pre, link];
}

const isPdf = (b) => new TextDecoder().decode(new Uint8Array(b, 0, Math.min(1024, b.byteLength))).includes("%PDF-");
function reportBytes(d) {
  const key = `${d.repo}@${d.commit}:${d.report.path}`, kk = `${ctx.org}/pdf:${key}`;
  const get = () => keptIf(d.commit, `pdf:${key}`, () => ghRaw(ctx.token, `/repos/${ctx.org}/${d.repo}/contents/${encodeURI(d.report.path)}?ref=${d.commit}`));
  // What was kept may not be a PDF (an older dev server answered with JSON): dropped and asked for again.
  st.pdf[key] ||= get().then(async (b) => {
    if (isPdf(b)) return b;
    await drop(kk);
    if (isPdf(b = await get())) return b;
    drop(kk);
    throw new Error(`${d.report.path} isn't a PDF`);
  }).then((b) => b.slice(0));   // a copy: pdf.js takes the one it's given
  return st.pdf[key];
}
function reportDoc(d) {
  const key = `doc:${d.repo}@${d.commit}:${d.report.path}`;
  st.pdf[key] ||= reportBytes(d).then(loadPdf);
  return st.pdf[key];
}
async function reportUrl(d) {
  const key = `url:${d.repo}@${d.commit}:${d.report.path}`;
  st.pdf[key] ||= reportBytes(d).then((buf) => URL.createObjectURL(new Blob([buf], { type: "application/pdf" })));
  return st.pdf[key];
}

function itemCard(g, item) {
  const d = g.data, staff = staffOf(g);
  const ai = d.ai?.items?.[item.id];
  const mine = staff.items[item.id] || {};
  const said = g.students?.answers?.[item.id];
  const set = (k, v) => {
    const cur = staff.items[item.id] || {};
    staff.items[item.id] = { ...cur, [k]: v, by: ctx.login, at: now() };
    if (!staff.items[item.id][k]) delete staff.items[item.id][k];
    st.touched.items.add(item.id);
    renderVerdictPill();
    agreePill();
  };
  const vp = h("span");
  const renderVerdictPill = () => {
    const v = staff.items[item.id]?.verdict;
    vp.replaceChildren(v ? pill(E.VERDICT[v].label, E.VERDICT[v].kind) : pill("not judged", ""));
  };
  renderVerdictPill();

  const head = h("span.eval-item-head", h("strong", item.text), " ", h(`span.eval-kind.${item.kind}`, item.kind), " ", h("span.eval-ev", (EVIDENCE[item.evidence] || EVIDENCE.code).label), " ", h("span.hint", `${item.variant ? `${item.variant} variant · ` : ""}${item.optional ? "optional · " : ""}statement p. ${item.statement?.page ?? "?"}`), " ", vp);
  const seen = seesAI(g);
  const ap = h("span");
  const agreePill = () => {
    const a = E.agrees(g, item.id);
    ap.replaceChildren(a === null || !seen ? "" : a ? pill("same as Claude", "ok") : pill("differs from Claude", "warn"));
  };
  agreePill();

  // Folded under its head: the rest is made (and the report's pages fetched) when opened.
  const card = fold(`item:${item.id}`, head, () => {
    const out = [item.statement?.quote ? h("blockquote.sub", `“${item.statement.quote}”`) : null];
    // The evidence, by the item's kind of evidence (EVIDENCE): shown, not just pointed at.
    const ev = EVIDENCE[item.evidence] || EVIDENCE.code;
    out.push(h("p.hint.eval-ask", ev.ask));
    const evidence = h("div.eval-evidence");
    for (const part of ev.show) evidence.append(...SHOW[part](g, item, ai));
    if (!evidence.children.length) evidence.append(h("p.hint", ev.empty));
    out.push(evidence);

    const facts = h("div.row.eval-facts");
    if (item.kind !== "report" && !item.optional) {
      facts.append(h("span", "Students: ", said?.answer
        ? pill(said.answer, { Done: "ok", Partly: "warn", "Not done": "bad" }[said.answer])
        : h("span.hint", "no answer")));
    }
    if (seen && ai?.status) {
      const s = E.STATUS[ai.status] || { label: ai.status, kind: "" };
      facts.append(h("span", "Claude: ", pill(`${s.mark || ""} ${s.label}`, s.kind), ai.confidence ? h("span.hint", ` ${ai.confidence} confidence`) : null, " ", ai.summary || ""));
    }
    if (seen && ai?.omission) facts.append(h("span.hint", ai.omission.reasonable ? "No code, and that's reasonable: " : "No code, and there should be: ", ai.omission.why));
    out.push(facts);

    // The staff's own judgement.
    out.push(h("div.row.eval-staff",
      verdictButtons(mine.verdict, (v) => set("verdict", v)),
      ap,
      tagPicker(g, item.id)),
    h("textarea.wide", { rows: 1, placeholder: "Note (why)", value: mine.note || "", oninput: (e) => set("note", e.target.value) }));
    return out;
  });
  card.id = `item-${item.id}`;
  card.classList.add("eval-item");
  return card;
}

// ---------- evidence: a new kind is one entry here ----------
// Each item says what proves it (`evidence` in the checklist); that decides what
// its card shows, from Claude's findings (code, report, results) or computed (check).
const EVIDENCE = {
  code: { label: "code", ask: "Is this in their code? The pointers below are places to look, each marked with whether they wrote or changed it.", show: ["code", "report"], empty: "Nothing pointed at for this: look in their repository." },
  config: { label: "configuration", ask: "Did they set this up as asked? The lines below are the ones they set.", show: ["code", "report"], empty: "Nothing pointed at for this: look in their repository." },
  results: { label: "results", ask: "Did they measure this and report it? The quotes, raw results and scripts are below.", show: ["report", "results", "code"], empty: "Nothing pointed at for this: look in the report and their results." },
  report: { label: "report", ask: "Does the report do this? Judge from the report above.", show: ["report"], empty: "Judge this from the report above." },
  check: { label: "computed", ask: "Worked out from their repository: \"yes\" is Met. On \"no\" or \"can't tell\", the details say what to look at.", show: ["check"], empty: "" },
};
const SHOW = {
  // Each quote with its page of the report, inline: open from the start when the
  // report is the evidence, a click away otherwise.
  report: (g, item, ai) => (ai?.report || []).map((r) => {
    const page = h("div.eval-page");
    const toggle = h("button.linkish", { type: "button", title: "Show this page here", onclick: () => {
      if (page.firstChild) return page.replaceChildren();
      if (!PDF.test(g.data.report?.path || "")) return page.replaceChildren(h("p.hint", "The report isn't a PDF, so its pages can't be shown: find the quote in it, above."));
      // The note is rewritten in place: moving the view would lose its scroll.
      const note = h("p.hint", "Loading…"), view = h("div");
      page.replaceChildren(note, view);
      reportDoc(g.data).then((doc) => showQuote(view, doc, r.page, r.quote)).then(async ({ page: p, found }) => {
        const url = await reportUrl(g.data);
        note.replaceChildren(found ? (p === r.page ? `Page ${p}, the quote marked. ` : `Found on page ${p}, not ${r.page}, and marked. `)
          : `These words aren't in the report's text (Claude may have paraphrased): page ${r.page} whole. `,
          h("a", { href: `${url}#page=${p}`, target: "_blank", rel: "noopener" }, "Open the PDF"));
      }).catch((e) => page.replaceChildren(pill(`Couldn't load the report: ${e.message}`, "bad")));
    } }, `Report p. ${r.page}`);
    if (item.evidence === "report") setTimeout(() => toggle.click());
    return h("blockquote.eval-quote", toggle, " ", h("q", r.quote), r.note && seesAI(g) ? h("span.hint", ` (${r.note})`) : null, page);
  }),
  code: (g, item, ai) => (ai?.code || []).map((p) => pointer(g.data, p, true, seesAI(g))),
  results: (g, item, ai) => (ai?.results || []).map((p) => pointer(g.data, p, false, seesAI(g))),
  check: (g, item) => {
    const box = h("div.eval-check", h("p.hint", "Working it out…"));
    const run = CHECK_TYPES[item.check?.type];
    if (!run) box.replaceChildren(pill(`unknown check ${item.check?.type}`, "bad"));
    else run(g.data, item.check).then((r) => box.replaceChildren(h("p", pill(r.ok ? "yes" : r.ok === false ? "no" : "can't tell", r.ok ? "ok" : r.ok === false ? "bad" : "warn"), " ", r.summary), r.detail || ""))
      .catch((e) => box.replaceChildren(pill(`Couldn't check: ${e.message}`, "bad")));
    return [box];
  },
};

// Computed checks: what needs no judgement, from the repository itself. A checklist
// item opts in by naming one (evidence "check"), so a course uses only those that fit
// it: unchanged, pages and commit_point suit any course; endpoints is one course's
// (Azure Functions), kept as the example of adding your own as one more entry here.
const CHECK_TYPES = {
  // Files the group should not have changed, compared with what they started from.
  async unchanged(d, c) {
    const mine = await treeOf(d.repo, d.commit);
    const under = (p) => c.paths.some((x) => p === x || p.startsWith(x.replace(/\/?$/, "/")));
    const rows = [];
    for (const [path, sha] of mine) {
      if (!under(path)) continue;
      const base = await baseOf(d, path);
      if (!base) rows.push({ path, what: "added" }); else if (base.sha !== sha) rows.push({ path, what: "changed" });
    }
    for (const src of await sourcesOf(d)) for (const path of src.files.keys())
      if (under(path) && !mine.has(path) && !rows.some((r) => r.path === path)) rows.push({ path, what: "removed" });
    return { ok: !rows.some((r) => r.what !== "added"), summary: rows.length ? `${rows.length} file(s) differ in ${c.paths.join(", ")}` : `${c.paths.join(", ")}: unchanged`,
      detail: rows.length ? h("ul.eval-pointers", rows.map((r) => h("li", r.what === "removed" ? `${r.path} — removed` : [pointer(d, { path: r.path }, false), ` — ${r.what}`]))) : null };
  },
  // Every endpoint of the statement served by a function at the same path (Azure
  // Functions: HTTP triggers under host.json's routePrefix). `c.prefix` is the one
  // the statement uses, if any: another is told, not failed.
  async endpoints(d, c) {
    const mine = await treeOf(d.repo, d.commit);
    const java = [...mine.keys()].filter((p) => p.startsWith(`${c.root}/`) && p.endsWith(".java"));
    const host = mine.has(`${c.root}/host.json`) ? JSON.parse(await fileAt(d.repo, d.commit, `${c.root}/host.json`)) : {};
    const prefix = host.extensions?.http?.routePrefix ?? "api";
    const found = (await Promise.all(java.map(async (path) => httpTriggers(path, await fileAt(d.repo, d.commit, path))))).flat();
    const norm = (r) => r.replace(/\{[^}]*\}/g, "{}").replace(/^\/+|\/+$/g, "");
    const match = (ep) => found.find((f) => norm(f.route) === ep.path && (!f.methods.length || f.methods.includes(ep.method)));
    const rows = c.endpoints.map((ep) => ({ ep, fn: match(ep) }));
    const missing = rows.filter((r) => !r.fn).length;
    return { ok: missing === 0, summary: `${rows.length - missing} of ${rows.length} endpoints served at /${prefix}/…${!c.prefix || prefix === c.prefix ? "" : `, not /${c.prefix}/… as in the statement`}.`,
      detail: h("table.compare.plain", h("tbody", rows.map(({ ep, fn }) => h("tr", h("td", h("code", `${ep.method} /${ep.path}`)),
        h("td", fn ? h("a", { href: blob(d.repo, d.commit, fn.path, fn.line), target: "_blank", rel: "noopener" }, `${fn.name} (${fn.path.split("/").pop()}:${fn.line})`) : pill("missing", "bad")))))) };
  },
  // The commit point the report states, against the commit being graded.
  async commit_point(d) {
    const rp = d.report || {}, cp = rp.commit_point, graded = (d.commit || "").slice(0, 7);
    if (!cp) return { ok: false, summary: "The report states no commit point." };
    if (!rp.commit_point_found) return { ok: false, summary: `The report states ${cp}, which isn't in their repository.` };
    if (d.commit?.startsWith(cp) || cp.startsWith(d.commit || "-")) return { ok: true, summary: `The report states ${cp}, the commit being graded.` };
    return { ok: null, summary: `The report states ${cp.slice(0, 7)}; the commit graded is ${graded} (${d.commit_rule || "by the deadline rule"}). Met if they only differ in the report or files that don't matter:`,
      detail: h("p", h("a", { href: `https://github.com/${ctx.org}/${d.repo}/compare/${cp}...${d.commit}`, target: "_blank", rel: "noopener" }, `what changed from ${cp.slice(0, 7)} to ${graded}`)) };
  },
  // The report's length, counted from the PDF.
  async pages(d, c) {
    if (!d.report?.path) return { ok: false, summary: "No report." };
    const text = new TextDecoder("latin1").decode(await reportBytes(d));
    const counts = [...text.matchAll(/\/Count\s+(\d+)/g)].map((m) => +m[1]);
    const n = Math.max(text.match(/\/Type\s*\/Page(?![s\w])/g)?.length || 0, ...counts, 0);
    if (!n) return { ok: null, summary: "Couldn't count the pages; look at the report." };
    return { ok: n <= c.max, summary: `${n} page${n === 1 ? "" : "s"} (at most ${c.max}).` };
  },
};

// The HTTP functions in a Java file: {name, methods, route, path, line}.
function httpTriggers(path, text) {
  const out = [];
  for (const m of text.matchAll(/@HttpTrigger\s*\(/g)) {
    let i = m.index + m[0].length, depth = 1;
    while (i < text.length && depth) { if (text[i] === "(") depth++; else if (text[i] === ")") depth--; i++; }
    const args = text.slice(m.index, i);
    const before = text.slice(0, m.index);
    const names = [...before.matchAll(/@FunctionName\s*\(\s*"([^"]+)"/g)];
    out.push({ path, line: before.split("\n").length, name: names.length ? names.at(-1)[1] : "?",
      methods: [...args.matchAll(/HttpMethod\.(\w+)/g)].map((x) => x[1]),
      route: args.match(/route\s*=\s*"([^"]*)"/)?.[1] ?? names.at(-1)?.[1] ?? "" });
  }
  return out;
}

// The verdict: one button per entry of E.VERDICT, worst first; clicking the
// chosen one again clears it.
function verdictButtons(current, choose) {
  const wrap = h("span.eval-verdicts");
  const buttons = Object.entries(E.VERDICT).reverse().map(([k, v]) => h(`button.btn.small.verdict.${v.kind}`, {
    type: "button", "aria-pressed": String(current === k), onclick: () => {
      current = current === k ? "" : k;
      for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.v === current));
      choose(current);
    } }, v.label));
  buttons.forEach((b, i) => { b.dataset.v = Object.keys(E.VERDICT).reverse()[i]; });
  wrap.append(...buttons);
  return wrap;
}

// A code pointer: a permalink and the lines themselves, loaded when shown, as a
// diff against the code handed out (the checklist's `base`), so what the group
// wrote stands out from what they were given.
const decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
// At a commit (a sha), nothing changes: kept in this browser (store.js).
const fixed = (ref) => /^[0-9a-f]{40}$/.test(ref || "");
const keptIf = (ref, key, make) => fixed(ref) ? kept(`${ctx.org}/${key}`, make) : make();
function fileAt(repo, ref, path) {
  const key = `${repo}@${ref}:${path}`;
  st.code[key] ||= keptIf(ref, key, () => gh(ctx.token, "GET", `/repos/${ctx.org}/${repo}/contents/${encodeURI(path)}${ref ? `?ref=${ref}` : ""}`)
    .then((f) => decode(f.content), (e) => { if (e.status === 404) return null; throw e; }));
  return st.code[key];
}
// Every file of a repository at a commit, path -> blob sha.
function treeOf(repo, ref) {
  const key = `tree:${repo}@${ref}`;
  st.code[key] ||= keptIf(ref, key, () => gh(ctx.token, "GET", `/repos/${ctx.org}/${repo}/git/trees/${ref}?recursive=1`)
    .then((t) => t.tree.filter((x) => x.type === "blob").map((x) => [x.path, x.sha]))).then((xs) => new Map(xs));
  return st.code[key];
}
// What the group started from, as the checklist's `base` says, in order: a
// folder of this repository ({path}: the handouts), or the group's own graded
// commit of an earlier part ({part}). A file is compared with the first one that
// has it; a file none has is new.
async function sourcesOf(d) {
  const key = `base:${st.asg}:${d.repo}`;
  st.code[key] ||= Promise.all((st.a.checklist?.base || []).map(async (src) => {
    if (src.path) {
      const tree = await treeOf(E.EVAL_REPO, "HEAD"), pre = src.path.replace(/\/?$/, "/"), files = new Map();
      for (const [k, v] of tree) if (k.startsWith(pre)) files.set(k.slice(pre.length), v);
      return { repo: E.EVAL_REPO, ref: null, prefix: pre, files, label: src.what || src.path };
    }
    const prev = await st.io.get(`${src.part}/groups/${d.group || st.group}.json`).catch(() => null);
    if (!prev?.data?.commit) return null;
    return { repo: prev.data.repo, ref: prev.data.commit, prefix: "", files: await treeOf(prev.data.repo, prev.data.commit), label: `their ${src.part}` };
  })).then((all) => all.filter(Boolean));
  return st.code[key];
}
async function baseOf(d, path) {
  for (const src of await sourcesOf(d)) if (src.files.has(path)) return { ...src, sha: src.files.get(path) };
  return null;
}
async function changesOf(d, path) {
  const hasBase = !!st.a.checklist?.base?.length;
  const base = hasBase ? await baseOf(d, path) : null;
  const [mine, given] = await Promise.all([fileAt(d.repo, d.commit, path), base ? fileAt(base.repo, base.ref, base.prefix + path) : null]);
  if (mine == null) throw new Error("not in the repository at this commit");
  const lines = mine.split("\n");
  if (!hasBase) return { lines, diff: null, kind: "" };
  if (given == null) return { lines, diff: lines.map((text, i) => ({ op: "+", text, n: i + 1 })), kind: "new" };
  return { lines, diff: E.lineDiff(given.split("\n"), lines), kind: "changed", from: base.label };
}
const isChange = (x) => x.op !== " ";
function diffLines(rows, width) {
  return rows.map((x) => x.gap ? h("span.eval-gap", "⋯\n")
    : h(`span${x.op === "+" ? ".eval-add" : x.op === "-" ? ".eval-del" : ""}`,
      `${x.op === "-" ? " ".repeat(width) : String(x.n).padStart(width)} ${x.op} ${x.text}\n`));
}
// `note`: whether to show Claude's note on it (hidden until the teacher asks).
function pointer(d, p, open, note = true) {
  const link = h("a", { href: blob(d.repo, d.commit, p.path, p.start, p.end), target: "_blank", rel: "noopener" },
    `${p.path}${p.start ? `:${p.start}${p.end && p.end !== p.start ? `-${p.end}` : ""}` : ""}`);
  const tag = h("span");
  const pre = h("pre.eval-snippet", "Loading…");
  const det = h("details", { open }, h("summary", link, " ", tag, note && p.note ? ` — ${p.note}` : ""), pre);
  // Loaded right away, so the summary says whether this is the group's code.
  changesOf(d, p.path).then(({ lines, diff, kind, from }) => {
    // The whole file as rows (with what was removed, when there's a base); the pointed lines shown,
    // and a "⋯" where it is cut, which opens all the lines on that side.
    const rows = diff || lines.map((text, i) => ({ op: " ", text, n: i + 1 }));
    const s = Math.max(1, p.start || 1), e = Math.min(lines.length, p.end || p.start || lines.length);
    const last = Math.min(e, s + SNIPPET_LINES - 1);
    const inside = (x) => x.op === "-" ? x.n > s && x.n <= last : x.n >= s && x.n <= last;
    let lo = rows.findIndex(inside), hi = rows.findLastIndex(inside) + 1;
    if (lo < 0) { lo = 0; hi = Math.min(rows.length, SNIPPET_LINES); }
    const width = String(lines.length).length;
    const changes = (a, b) => kind === "changed" ? rows.slice(a, b).filter(isChange).length : 0;
    const gap = (up) => {
      const n = up ? lo : rows.length - hi, c = up ? changes(0, lo) : changes(hi, rows.length);
      return h("button.eval-gap", { type: "button", title: up ? "Show the lines above" : "Show the lines below", onclick: () => {
        if (up) lo = 0; else hi = rows.length;
        draw();
      } }, `⋯ ${n} line${n === 1 ? "" : "s"} ${up ? "above" : "below"}${c ? ` · ${c} change${c === 1 ? "" : "s"}` : ""}`);
    };
    const draw = () => pre.replaceChildren(lo > 0 ? gap(true) : "", ...diffLines(rows.slice(lo, hi), width), hi < rows.length ? gap(false) : "");
    draw();
    if (!diff) { if (kind === "new") tag.replaceChildren(pill("new file", "ok")); return; }
    const shown = rows.filter(inside);
    const added = diff.filter((x) => x.op === "+").length, removed = diff.filter((x) => x.op === "-").length;
    tag.replaceChildren(kind === "new" ? pill("new file", "ok")
      : !added && !removed ? pill(`unchanged from ${from}`, "bad")
      : shown.some(isChange) ? pill(`changed here: +${shown.filter((x) => x.op === "+").length} −${shown.filter((x) => x.op === "-").length}`, "ok")
      : pill(`unchanged here from ${from} (+${added} −${removed} elsewhere)`, "warn"));
  }).catch((err) => { pre.textContent = `Couldn't read it: ${err.message}`; });
  return det;
}

// ---------- tags ----------
function tagPicker(g, itemId) {
  const staff = staffOf(g);
  const tags = st.a.tags.data.tags || [];
  const given = staff.tags.filter((t) => t.item === itemId);
  const wrap = h("span.eval-tags",
    given.map((t) => {
      const tag = tags.find((x) => x.id === t.tag);
      return h("span.pill.warn", `${tag?.text || t.tag}${tag?.points != null ? ` (${tag.points})` : ""} `,
        h("button.linkish", { type: "button", title: "Remove", onclick: () => {
          staff.tags = staff.tags.filter((x) => x !== t); st.touched.tags = true; render();
        } }, "×"));
    }));
  const options = tags.filter((t) => !given.some((x) => x.tag === t.id));
  const give = (id) => { staff.tags.push({ tag: id, item: itemId, note: "", by: ctx.login, at: now() }); st.touched.tags = true; render(); };
  // "New tag…" turns the dropdown into a small form: the tag is made for this item and given to it.
  const create = () => {
    const text = h("input", { placeholder: "What's wrong, in a few words", size: 28 });
    const points = h("input", { type: "number", step: "0.1", value: "-0.5", style: "width:5em", title: "Points" });
    const add = async () => {
      const id = await newTag(text.value, Number(points.value), [itemId]);
      if (id) give(id);
    };
    text.addEventListener("keydown", (e) => { if (e.key === "Enter") add(); if (e.key === "Escape") render(); });
    picker.replaceWith(h("span.row", text, points, h("button.btn.small.primary", { type: "button", onclick: add }, "Add tag"),
      h("button.btn.small", { type: "button", onclick: render }, "Cancel")));
    text.focus();
  };
  const picker = h("select", { onchange: (e) => {
      if (e.target.value === "*new") return create();
      if (e.target.value) give(e.target.value);
    } },
    h("option", { value: "" }, "+ tag…"),
    h("option", { value: "*new" }, "New tag…"),
    options.map((t) => h("option", { value: t.id }, `${t.text}${t.points != null ? ` (${t.points})` : ""}${t.items?.includes(itemId) ? "" : " · other item"}`)));
  wrap.append(picker);
  return wrap;
}

function tagSummary(g) {
  const tags = st.a.tags.data.tags || [];
  const given = staffOf(g).tags;
  if (!given.length) return h("p.hint", "No tags given.");
  const total = given.reduce((s, t) => s + (tags.find((x) => x.id === t.tag)?.points || 0), 0);
  return h("p", `Tags: ${given.length}, adding up to ${Math.round(total * 100) / 100}.`);
}

async function save() {
  const g = st.a.groups[st.group];
  setStatus("evalSaveStatus", "Saving…");
  try {
    const t = st.touched;
    await E.saveStaff(st.io, `${st.asg}/groups/${st.group}.json`, g, t,
      `Evaluate ${st.group} (${[...t.items, ...t.comments, t.tags && "tags", t.grade && "grade", t.notes && "notes", t.aiSeen && "opened Claude's findings", t.dismissed.size && "dismissed alike code"].filter(Boolean).join(", ") || "read the report"}) by ${ctx.login}`);
    st.touched = fresh();
    setStatus("evalSaveStatus", "Saved.", "ok");
  } catch (e) { setStatus("evalSaveStatus", e.message, "bad"); }
}

function renderTags(body) {
  const tags = st.a.tags.data.tags || [];
  const items = st.a.checklist.items;
  body.append(h("p.hint", "A tag is a deduction (or bonus) defined once and reused, so the same mistake costs the same everywhere. Linking it to checklist items lets the consistency check find groups with the same problem and no tag."));
  const used = (id) => Object.values(st.a.groups).filter((g) => staffOf(g).tags.some((t) => t.tag === id)).length;
  body.append(h("table.compare", h("thead", h("tr", h("th", "Tag"), h("th", "Points"), h("th", "Items"), h("th", "Groups"))),
    h("tbody", tags.map((t) => h("tr", h("td", t.text), h("td", String(t.points ?? "")),
      h("td", (t.items || []).join(", ")), h("td", String(used(t.id))))))));

  const text = h("input.wide", { placeholder: "What's wrong, in a few words" });
  const points = h("input", { type: "number", step: "0.1", value: "-0.5" });
  const linked = h("select", { multiple: true, size: Math.min(8, items.length) }, items.map((i) => h("option", { value: i.id }, `${i.id}: ${i.text.slice(0, 60)}`)));
  body.append(h("div.card", h("h3", "New tag"), h("label", "Text ", text), h("label", "Points ", points),
    h("label", "Items it is about ", linked),
    h("button.btn.small.primary", { type: "button", onclick: async () => {
      if (await newTag(text.value, Number(points.value), [...linked.selectedOptions].map((o) => o.value))) render();
    } }, "Add tag")));
}

// A new tag in this part's tags.json (a commit, so every teacher gets it); its id, or null.
async function newTag(text, points, items) {
  const t = text.trim();
  if (!t) { setStatus("evalStatus", "A tag needs some text.", "bad"); return null; }
  const id = "t-" + t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  const tag = { id, text: t, points, items, by: ctx.login, at: now() };
  try {
    st.a.tags = await E.updateShared(st.io, `${st.asg}/tags.json`, (data) => {
      data.tags = (data.tags || []).filter((x) => x.id !== id);
      data.tags.push(tag);
    }, `Tag "${t}" by ${ctx.login}`, { tags: [] });
    setStatus("evalStatus", `Tag “${t}” saved.`, "ok");
    return id;
  } catch (e) { setStatus("evalStatus", e.message, "bad"); return null; }
}

// ---------- all groups at once ----------
function renderGrid(body) {
  const a = st.a;
  const names = Object.keys(a.groups).sort();
  const cell = (g, item) => {
    const v = g.data.staff?.items?.[item.id]?.verdict;
    const ai = seesAI(g) ? g.data.ai?.items?.[item.id]?.status : null;
    const s = v ? E.VERDICT[v] : null;
    return h(`td.eval-cell${s ? "." + s.kind : ""}`, { title: `${item.text}\nStaff: ${s?.label || "—"}${ai ? `\nClaude: ${E.STATUS[ai]?.label}` : ""}`,
      onclick: () => { switchGroup(g.data.group || names.find((n) => a.groups[n] === g)); setTimeout(() => $(`item-${item.id}`)?.scrollIntoView(), 0); } },
      s ? s.label : h("span.hint", E.STATUS[ai]?.mark || "·"));
  };
  body.append(h("p.hint", "Your verdicts; where there is none yet and you've opened Claude's findings for that group, Claude's in grey. Click a cell to open it."));
  body.append(h("div.table-scroll", h("table.compare.eval-grid",
    h("thead", h("tr", h("th", "Item"), names.map((n) => h("th", n)))),
    h("tbody", a.checklist.items.map((item) => h("tr", h("th", { title: item.text }, item.id), names.map((n) => cell(a.groups[n], item))))))));
}

// ---------- summary: every part of each group, side by side ----------
// The teacher's overall comments and grade per part, and Claude's opinion of
// their AI use where this teacher has opened Claude's findings for that part.
// Claude's opinion of their AI use, shown once the teacher has seen it: one line per
// aspect, or (`short`) one pill, the highest of the AI-use levels (E.USAGE lists them
// highest first), every aspect on hovering, and another when text was copied.
const usageSum = (g, short = false, u = g.data.ai?.usage) => {
  if (!u || !seesAI(g)) return null;
  const asps = E.USAGE_ASPECTS.filter((asp) => u[asp.id]);
  if (!short) return h("div.eval-usage-sum", asps.map((asp) => h("div", `${asp.label}: `, usagePill(asp, u[asp.id]))));
  const order = Object.keys(E.USAGE), top = asps.filter((asp) => asp.levels === E.USAGE && order.includes(u[asp.id].level))
    .map((asp) => u[asp.id].level).sort((x, y) => order.indexOf(x) - order.indexOf(y))[0];
  const title = asps.map((asp) => `${asp.label}: ${asp.levels[u[asp.id].level]?.label || u[asp.id].level}`).join("\n");
  const copied = asps.filter((asp) => asp.levels === E.PEERS && u[asp.id].level === "copied");
  if (!top && !copied.length) return null;
  return h("div.eval-usage-sum.short", top ? h(`span.pill${E.USAGE[top].kind ? "." + E.USAGE[top].kind : ""}`, { title }, `AI: ${top}`) : null,
    copied.length ? h("span.pill.bad", { title: copied.map((asp) => `${asp.label}: ${u[asp.id].summary || "copied"}`).join("\n") }, "Plagiarism/Copying") : null);
};

function renderSummary(body) {
  const parts = partNames();
  const names = groupsOfProject().sort((x, y) => mineToGrade(y) - mineToGrade(x));
  body.append(h("p.hint", "Each group's parts side by side: your overall comments and grade, and Claude's opinion of their AI use once you've opened Claude's findings for that part."));
  for (const n of names) {
    const rows = parts.filter((p) => st.parts[p].groups[n] || st.parts[p].undelivered.includes(n)).map((p) => {
      const a = st.parts[p], g = a.groups[n];
      if (!g) return h("tr", h("th", partLabel(p)), h("td", { colspan: 3 }, notDelivered()));
      const staff = staffOf(g), u = g.data.ai?.usage;
      const notes = (a.checklist.notes || []).filter((x) => staff.comments[x.id]);
      return h("tr",
        h("th", h("button.linkish", { type: "button", onclick: () => selectPart(p, { group: n, tab: "group" }) && scrollTo(0, 0) }, partLabel(p))),
        h("td", staff.grade ?? h("span.hint", "—")),
        h("td", staff.comments.overall ? h("p.eval-pre", staff.comments.overall) : h("span.hint", "no comment yet"),
          notes.map((x) => h("p.eval-pre", h("strong", `${x.text} `), staff.comments[x.id]))),
        h("td", !u ? h("span.hint", "—")
          : !seesAI(g) ? h("span.hint", "hidden until you open Claude's findings for this part")
          : usageSum(g)));
    });
    body.append(h("div.card", h("h3", n, " ", mineToGrade(n) ? pill("yours", "ok") : null),
      h("table.compare", h("thead", h("tr", h("th", "Part"), h("th", "Grade"), h("th", "Your overall comments"), h("th", "AI use (Claude)"))),
        h("tbody", rows))));
  }
}

// ---------- consistency ----------
function renderConsistency(body) {
  const a = st.a;
  const flags = E.allFlags(a);
  body.append(h("p.hint", "Nothing here is a new criterion: each flag points at a place where your own verdicts or tags disagree with each other, or (from Claude, after reading) with the statement. Resolve each one, saying why."));
  const groups = [...E.CHECKS.map((c) => ({ id: c.id, label: c.label, help: c.help })),
    { id: "missed-tag", label: "Claude: a tag that seems to apply elsewhere", help: "Claude looked for each tag's problem in the groups without it." },
    { id: "statement", label: "Claude: against the statement", help: "A deduction the statement doesn't ask for, or asks ambiguously." },
    { id: "item-mismatch", label: "Claude: other", help: "" }];
  for (const gdef of groups) {
    const mine = flags.filter((f) => f.check === gdef.id);
    if (!mine.length) continue;
    const open = mine.filter((f) => !E.resolutionOf(a, f)).length;
    body.append(h("details.card", { open: open > 0 },
      h("summary", `${gdef.label} — ${open} open of ${mine.length}`),
      gdef.help ? h("p.hint", gdef.help) : null,
      h("ul.eval-flags", mine.map((f) => flagRow(f)))));
  }
  if (!flags.length) body.append(h("p", "No inconsistencies found."));
}

function flagRow(f) {
  const a = st.a;
  const res = E.resolutionOf(a, f);
  const why = h("input.wide", { placeholder: "Why", value: res?.why || "" });
  const resolve = (status) => async () => {
    try {
      st.a.review = await E.updateShared(st.io, `${st.asg}/review.json`, (data) => {
        data.resolutions ||= {};
        if (status) data.resolutions[f.id] = { status, why: why.value.trim(), by: ctx.login, at: now() };
        else delete data.resolutions[f.id];
      }, `Resolve ${f.id} by ${ctx.login}`, { flags: [], resolutions: {} });
      render();
    } catch (e) { setStatus("evalStatus", e.message, "bad"); }
  };
  return h(`li.${res ? "ok" : f.kind}`,
    h("div", f.message),
    f.evidence?.length ? h("ul.eval-pointers", f.evidence.map((ev) => h("li",
      ev.group ? `${ev.group}: ` : "", ev.path ? pointer(a.groups[ev.group]?.data || {}, ev, false) : null,
      ev.page ? `report p. ${ev.page} ` : "", ev.note || ""))) : null,
    h("div.row",
      f.groups?.map((n) => h("button.linkish", { type: "button", onclick: () => {
        switchGroup(n);
        if (f.item) setTimeout(() => $(`item-${f.item}`)?.scrollIntoView(), 0);
      } }, n)),
      res ? [pill(res.status === "applies" ? "Fixed" : "Not a problem", "ok"), ` ${res.why} (${res.by})`,
        h("button.btn.small", { type: "button", onclick: resolve(null) }, "Reopen")]
        : [why, h("button.btn.small", { type: "button", onclick: resolve("applies") }, "Right, fixed it"),
          h("button.btn.small", { type: "button", onclick: resolve("not-applies") }, "Not a problem")]));
}
