// Replays recorded play from the server version and compares every answer. parity.html runs one character per frame.
import { get, post, useDatabase } from "../docs/store.js";
import { GameError } from "../docs/engine.js";

const wait = (r) => new Promise((ok, no) => { r.onsuccess = ok; r.onerror = no; r.onblocked = ok; });
// Times differ by nature; the rest are fields only one of the versions has.
const TIMES = new Set(["now", "started", "lastSetAt", "lastWorkoutAt", "breakAnswered", "ts", "ended", "exported", "updated"]), SKIP = new Set(["pcCopy", "rng"]);
/** First difference between the server's value a and ours b, or null. Extra fields on our side are collected in extra. */
export function diff(a, b, path, extra) {
  if (TIMES.has(path.split(".").at(-1))) return (a == null) === (b == null) ? null : `${path}: ${a} / ${b}`;
  if (typeof a === "number" && typeof b === "number") return a === b || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a)) ? null : `${path}: ${a} / ${b}`;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b ? null : `${path}: ${JSON.stringify(a)} / ${JSON.stringify(b)}`;
  if (Array.isArray(a)) { if (a.length !== b.length) return `${path}: ${a.length} items / ${b.length}`; for (let i = 0; i < a.length; i++) { const d = diff(a[i], b[i], `${path}.${i}`, extra); if (d) return d; } return null; }
  for (const k of Object.keys(b)) if (!(k in a)) extra.add(`${path.replace(/\.\d+/g, "[]")}.${k}`);
  const quest = /\bquests\.\d+$/.test(path);   // the server adds two worked-out flags to each quest, which no screen reads
  for (const k of Object.keys(a)) if (!SKIP.has(k) && !(quest && (k === "started" || k === "finished"))) { const d = diff(a[k], b[k], `${path}.${k}`, extra); if (d) return d; }
  return null;
}

export async function run(url, report) {
  const RealDate = Date, t0 = performance.now(), name = "ironquest-parity-" + Math.random().toString(36).slice(2), extra = new Set(), count = {};
  const rec = await new Response((await fetch(url)).body.pipeThrough(new DecompressionStream("gzip"))).json(); let at = RealDate.parse(rec.first.now);
  // The recording's clock, so "days since your last workout" comes out the same whenever this runs.
  globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(at); } static now() { return at; } };
  useDatabase(name); const bad = []; let ref = rec.first, i = 0;
  try {
    const first = (await post("restore", { text: rec.start })).state, d0 = diff(rec.first, first, "start", extra); if (d0) bad.push(d0);
    for (; i < rec.steps.length && bad.length < 5; i++) {
      const s = rec.steps[i]; if (s.delta?.now) at = RealDate.parse(s.delta.now); let r, err = null;
      const body = s.p === "settings" ? { ...s.b, unit: "lb" } : s.b;
      try { r = await post(s.p, body); } catch (e) { if (!(e instanceof GameError)) throw e; err = e.message; }
      count[s.p + (s.error ? " refused" : "")] = (count[s.p + (s.error ? " refused" : "")] ?? 0) + 1; let d;
      if (s.error || err) d = s.error === err ? null : `error: ${s.error} / ${err}`;
      else { ref = { ...ref, ...s.delta }; d = diff(s.events, r.events, "events", extra) ?? diff(ref, r.state, "state", extra) ?? diff(s.extra, r.extra, "extra", extra); }
      if (d) bad.push(`step ${i} ${s.p} ${JSON.stringify(s.b)}: ${d}`);
      if (i % 100 === 0) report?.(`${i} of ${rec.steps.length}`);
    }
    if (!bad.length) {
      const [h, e] = [await get("history"), await get("export")], ex = JSON.parse(rec.export.replace(/("rng"\s*:\s*)(\d+)/g, '$1"$2"')), noIds = (l) => l.map(({ id, ...x }) => x);
      for (const [n, a, b] of [["history.tm", rec.history.tm, h.tm], ["history.sessions", rec.history.sessions, h.sessions], ["history.amraps", rec.history.amraps, h.amraps], ["save", ex.save[0].state, e.save[0].state], ["sets", noIds(ex.sets), noIds(e.sets)], ["training maxes", noIds(ex.trainingMaxes), noIds(e.trainingMaxes)], ["workouts", ex.workouts, e.workouts]]) { const d = diff(a, b, n, extra); if (d) bad.push(d); }
      if (ex.save[0].state.rng !== e.save[0].state.rng) bad.push(`random state: ${ex.save[0].state.rng} / ${e.save[0].state.rng}`);
    }
  } finally { globalThis.Date = RealDate; await wait(indexedDB.deleteDatabase(name)); }
  const s = ref; return { url, steps: i, of: rec.steps.length, bad, count, onlyOurs: [...extra].filter((x) => !/\.id$/.test(x)), week: s.week, workouts: s.workouts, combat: s.combat, kills: Object.values(s.kills).reduce((a, b) => a + b, 0), log: Object.keys(s.log).length, seconds: +((performance.now() - t0) / 1000).toFixed(1) };
}
