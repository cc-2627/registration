// A report page drawn here with pdf.js (vendored: the page loads no code from
// elsewhere), scrolled to the words a finding quotes and with them marked, so
// the grader reads the lines that matter instead of hunting through the page.

let lib;
function pdfjs() {
  lib ||= import("../vendor/pdf.min.mjs").then((m) => {
    m.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdf.worker.min.mjs", import.meta.url).href;
    return m;
  });
  return lib;
}

// The PDF from its bytes. pdf.js takes the buffer it's given, so it gets a copy.
export async function loadPdf(bytes) {
  const m = await pdfjs();
  return m.getDocument({ data: new Uint8Array(bytes.slice(0)), isEvalSupported: false }).promise;
}

// Quotes and PDF text differ in spacing, hyphenation, ligatures and
// punctuation, so both are compared as bare lowercase letters and digits.
const norm = (s) => s.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");

// The page's text as one normalized string, each character mapped back to its
// text item and its place in it.
function textIndex(items) {
  let text = "";
  const at = [];
  items.forEach((it, i) => [...(it.str || "")].forEach((c, j) => {
    for (const x of norm(c)) { text += x; at.push([i, j]); }
  }));
  return { text, at };
}

// Where the quote is in the text, as [start, end) spans. Elided parts ("...")
// are skipped; a fragment not found word for word is matched by its first and
// last few words, as findings sometimes paraphrase the middle.
function findQuote(idx, quote) {
  const spans = [];
  for (const frag of quote.split(/\[?(?:\.\.\.|…)\]?/)) {
    const q = norm(frag);
    if (q.length < 4) continue;
    const k = idx.text.indexOf(q);
    if (k >= 0) { spans.push([k, k + q.length]); continue; }
    const words = frag.split(/\s+/).map(norm).filter(Boolean);
    const head = words.slice(0, 6).join(""), tail = words.slice(-6).join("");
    const a = head.length >= 8 ? idx.text.indexOf(head) : -1;
    const b = tail.length >= 8 ? idx.text.indexOf(tail, Math.max(a, 0)) : -1;
    if (a >= 0 && b >= a && b - a < 3 * q.length) spans.push([a, b + tail.length]);
    else if (a >= 0) spans.push([a, a + head.length]);
    else if (b >= 0) spans.push([b, b + tail.length]);
  }
  return spans;
}

// Boxes on the drawn page for the spans: per text item, from the first to the
// last matched character (widths taken as even across an item's characters).
function boxes(m, viewport, items, idx, spans) {
  const per = new Map();
  for (const [s, e] of spans) for (let k = s; k < e; k++) {
    const [i, j] = idx.at[k], r = per.get(i);
    per.set(i, r ? [Math.min(r[0], j), Math.max(r[1], j)] : [j, j]);
  }
  return [...per].map(([i, [j0, j1]]) => {
    const it = items[i], tx = m.Util.transform(viewport.transform, it.transform);
    const fh = Math.hypot(tx[2], tx[3]), w = it.width * viewport.scale, n = [...it.str].length;
    return { left: tx[4] + (w * j0) / n, top: tx[5] - fh, width: (w * (j1 + 1 - j0)) / n, height: fh * 1.25 };
  });
}

// A page drawn `width` pixels wide: {sheet (the element), viewport}.
async function drawPage(page, width) {
  const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
  const dpr = window.devicePixelRatio || 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  await page.render({ canvasContext: canvas.getContext("2d"), viewport, transform: dpr === 1 ? null : [dpr, 0, 0, dpr, 0, 0] }).promise;
  const sheet = document.createElement("div");
  sheet.className = "pdfq-sheet";
  sheet.style.height = `${viewport.height}px`;
  sheet.append(canvas);
  return { sheet, viewport };
}

// The whole document drawn into `el`, page after page, each one's place kept
// from the start so the scroll doesn't jump: the browser's own PDF viewer isn't
// used, as some browsers block it in a page that limits what it may load
// (Chrome's runs as an extension's frame).
export async function showDoc(el, doc) {
  const width = (el.clientWidth || 700) - 24;
  const first = (await doc.getPage(1)).getViewport({ scale: 1 });
  const slots = Array.from({ length: doc.numPages }, () => {
    const slot = document.createElement("div");
    slot.className = "pdfq-slot";
    slot.style.height = `${(width * first.height) / first.width}px`;
    return slot;
  });
  const box = document.createElement("div");
  box.className = "pdfq-doc";
  box.append(...slots);
  el.replaceChildren(box);
  for (const [i, slot] of slots.entries()) {
    if (!box.isConnected) return;   // the view was redrawn: this one is gone
    const { sheet } = await drawPage(await doc.getPage(i + 1), width);
    slot.style.height = "";
    slot.replaceChildren(sheet);
  }
}

// Draw the page with the quote into `el`. Looks on the stated page first, then
// its neighbours, then the rest, as page numbers in findings can be off.
// Returns {page, found}; when the words aren't found anywhere, it's the stated
// page, whole.
export async function showQuote(el, doc, pageNo, quote) {
  const m = await pdfjs();
  const near = [pageNo, pageNo - 1, pageNo + 1];
  const order = [...near, ...Array.from({ length: doc.numPages }, (_, i) => i + 1).filter((p) => !near.includes(p))]
    .filter((p) => p >= 1 && p <= doc.numPages);
  let hit = null;
  for (const p of order) {
    const page = await doc.getPage(p), items = (await page.getTextContent()).items;
    const idx = textIndex(items), spans = findQuote(idx, quote);
    if (spans.length) { hit = { p, page, items, idx, spans }; break; }
  }
  const page = hit?.page || await doc.getPage(Math.min(Math.max(pageNo, 1), doc.numPages));

  const { sheet, viewport } = await drawPage(page, el.clientWidth || 700);
  const marks = hit ? boxes(m, viewport, hit.items, hit.idx, hit.spans) : [];
  for (const b of marks) {
    const mark = document.createElement("div");
    mark.className = "pdfq-mark";
    for (const k of ["left", "top", "width", "height"]) mark.style[k] = `${b[k]}px`;
    sheet.append(mark);
  }

  // A window on the page from two lines above the quote to several below it, as
  // what follows a quote is usually what it's about; the rest of the page is a
  // scroll away, or the whole of it a click away.
  const frame = document.createElement("div");
  frame.className = "pdfq-frame";
  frame.append(sheet);
  el.replaceChildren(frame);
  if (marks.length) {
    const top = Math.min(...marks.map((b) => b.top)), bottom = Math.max(...marks.map((b) => b.top + b.height));
    const line = marks[0].height || 16, above = 2 * line;
    frame.style.height = `${Math.max(200, Math.min(bottom - top + above + 8 * line, window.innerHeight * 0.6, viewport.height))}px`;
    frame.scrollTop = top - above;
    const all = document.createElement("button");
    all.type = "button";
    all.className = "linkish";
    all.textContent = "Show the whole page";
    all.onclick = () => {
      const whole = frame.classList.toggle("whole");
      all.textContent = whole ? "Show just the quote" : "Show the whole page";
      if (!whole) frame.scrollTop = top - above;
    };
    el.append(all);
  }
  return { page: hit?.p ?? pageNo, found: !!hit };
}
