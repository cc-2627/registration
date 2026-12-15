// What the page fetched and won't change, kept in this browser (IndexedDB) so the
// next visit doesn't ask GitHub again: a file at a commit, a blob by its sha.
// Everything works without it (a private window, storage blocked): then it's
// only kept until the page closes.

const DB = "bedel", STORE = "kept";
let db = null;
function open() {
  db ||= new Promise((res) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
  return db;
}
async function call(mode, f) {
  const d = await open();
  if (!d) return undefined;
  return new Promise((res) => {
    try {
      const r = f(d.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(undefined);
    } catch { res(undefined); }
  });
}
export const recall = (key) => call("readonly", (s) => s.get(key));
export const keep = (key, value) => call("readwrite", (s) => s.put(value, key));
export const forget = (key) => call("readwrite", (s) => s.delete(key));

const memo = new Map();
// The value kept under `key`, or make() once and keep it. A failure isn't kept.
export function kept(key, make) {
  if (!memo.has(key)) memo.set(key, (async () => {
    const v = await recall(key);
    if (v !== undefined) return v;
    const made = await make();
    if (made !== undefined) keep(key, made);
    return made;
  })().catch((e) => { memo.delete(key); throw e; }));
  return memo.get(key);
}
export function drop(key) { memo.delete(key); return forget(key); }
