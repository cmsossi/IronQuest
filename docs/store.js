// Everything the page saves, in this browser's IndexedDB: the save itself, an undo stack, and history.
// Each action is one transaction, so a closed tab or a second tab can never leave half a change behind.
import { LIFTS } from "./content.js";
import { Engine, GameError, KG, upgrade, view } from "./engine.js";
import { parseBackup } from "./backup.js";

let NAME = "ironquest";
const STORES = ["save", "undo", "sets", "tms", "workouts", "meta"];
const req = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
let conn = null;
/** For the tests: work in another database, so they never touch a real save. */
export const useDatabase = (name) => { NAME = name; conn = null; };
const open = () => (conn ??= new Promise((ok, no) => {
  const r = indexedDB.open(NAME, 1);
  r.onupgradeneeded = () => { const d = r.result; for (const n of ["save", "meta"]) d.createObjectStore(n); for (const n of ["undo", "sets", "tms"]) d.createObjectStore(n, { keyPath: "id", autoIncrement: true }); d.createObjectStore("workouts", { keyPath: "id" }); };
  r.onsuccess = () => { const d = r.result; d.onversionchange = () => { d.close(); conn = null; }; d.onclose = () => (conn = null); ok(d); };
  r.onerror = () => { conn = null; no(r.error); };
}));
const wrap = (t) => Object.fromEntries(STORES.map((n) => {
  const s = t.objectStore(n), f = (k) => (...a) => req(s[k](...a));
  return [n, { get: f("get"), all: f("getAll"), put: f("put"), add: f("add"), del: f("delete"), clear: f("clear"), count: f("count"), last: async () => (await req(s.openKeyCursor(null, "prev")))?.key ?? 0 }];
}));
async function tx(f, mode = "readwrite") {
  let t; const begin = async () => (await open()).transaction(STORES, mode, { durability: "strict" });
  try { t = await begin(); } catch { conn = null; t = await begin(); }   // phones can drop the connection while the page sleeps
  const done = new Promise((ok, no) => { t.oncomplete = ok; t.onabort = () => no(t.error ?? new Error("The save was cancelled.")); }); done.catch(() => {});
  try { const r = await f(wrap(t)); await done; return r; }
  catch (e) { try { t.abort(); } catch { /* already over */ } if (!(e instanceof GameError)) conn = null; throw e; }
}

const now = () => new Date().toISOString();
const load = async (c) => { const r = await c.save.get(1); return r ? upgrade(r.state) : null; };
const need = async (c) => new Engine((await load(c)) ?? (() => { throw new GameError("Create your character first."); })());
const save = (c, s) => c.save.put({ state: s, updated: now() }, 1);
const logTm = (c, s, x) => c.tms.add({ ts: now(), week: s.week, lift: x.lift, old: x.old, new: x.new, reason: x.reason, unit: s.settings.unit });
const logWeek = async (c, s, before) => { if (s.week !== before) for (const x of s.lastWeek) await logTm(c, s, x); };
const state = (c0) => { const f = async (c) => { const s = await load(c); return s ? { ...view(s, (await c.undo.count()) > 0), backup: (await c.meta.get("backup")) ?? null } : { created: false }; }; return c0 ? f(c0) : tx(f, "readonly"); };
const done = async (c, events = [], extra = null) => ({ events, state: await state(c), extra });

/**
 * A change that is not a set (gear, shop, settings...). It is replayed onto the undo snapshots, so undoing a set
 * never silently reverts it. A snapshot that cannot take it (say, not enough gold yet) is dropped, with everything older.
 */
const change = (act, log) => tx(async (c) => {
  const e = await need(c); act(e); await save(c, e.S); for (const x of log?.(e.S) ?? []) await logTm(c, e.S, x);
  const snaps = (await c.undo.all()).reverse();
  for (let i = 0; i < snaps.length; i++) {
    const u = new Engine(upgrade(snaps[i].state));
    try { act(u); } catch (x) { if (!(x instanceof GameError)) throw x; for (const s of snaps.slice(i)) await c.undo.del(s.id); break; }
    await c.undo.put({ ...snaps[i], state: u.S });
  }
  return done(c, e.events);
});
const inSession = (e, id, msg) => { if (e.S.session?.id !== id) throw new GameError(msg); };

const GET = {
  state: () => state(),
  /** Older rows keep the unit they were logged in, and are shown in the current one. */
  history: () => tx(async (c) => {
    const unit = (await load(c)).settings.unit, cv = (v, u) => (u === unit ? v : +(v * (unit === "kg" ? KG : 1 / KG)).toFixed(1)), sessions = (await c.workouts.all()).reverse().slice(0, 60);
    return { sessions, tm: (await c.tms.all()).map((x) => ({ ...x, old: cv(x.old, x.unit), new: cv(x.new, x.unit) })),
      amraps: (await c.sets.all()).filter((x) => x.kind === "main" && x.target === 1 && x.result !== "skip").map((x) => ({ ts: x.ts, week: x.week, lift: x.lift, weight: cv(x.weight, x.unit), reps: x.reps })) };
  }, "readonly"),
  export: () => tx(async (c) => ({ app: "IronQuest", exported: now(), save: [await c.save.get(1)], sets: await c.sets.all(), trainingMaxes: await c.tms.all(), workouts: await c.workouts.all() }), "readonly"),
};
const POST = {
  create: (b) => tx(async (c) => {
    if (await load(c)) throw new GameError("A character already exists."); const s = Engine.create(b.name, b.max, b.settings); await save(c, s);
    for (const l of LIFTS) await logTm(c, s, { lift: l, old: s.tm[l], new: s.tm[l], reason: "Starting training max" }); return done(c);
  }),
  start: () => tx(async (c) => { const e = await need(c); e.start(); await c.undo.clear(); await save(c, e.S); return done(c, e.events); }),
  set: (b) => tx(async (c) => {
    const e = await need(c); inSession(e, b.session, "That workout has ended. Reload the page."); const before = structuredClone(e.S), lastSet = await c.sets.last();
    const x = e.logSet(b.quest, b.index, b.result, b.reps), ses = e.S.session; await c.undo.add({ state: before, lastSet });
    await c.sets.add({ ts: now(), session: ses.id, week: ses.week, day: ses.day, kind: x.kind, move: b.quest == null ? x.name : ses.quests[b.quest].move, name: x.name, lift: x.lift, weight: x.weight, target: x.target, reps: x.reps, result: x.result, special: x.special ? 1 : 0, damage: x.damage, unit: e.u });
    await save(c, e.S); return done(c, e.events);
  }),
  undo: () => tx(async (c) => {
    const u = (await c.undo.all()).at(-1); if (!u) throw new GameError("Nothing to undo.");
    await c.sets.del(IDBKeyRange.lowerBound(u.lastSet, true)); await c.undo.del(u.id); await save(c, upgrade(u.state)); return done(c);
  }),
  finish: (b) => tx(async (c) => {
    const e = await need(c), week = e.S.week, n = e.S.workouts; inSession(e, b.session, "That workout has already ended."); const ses = e.finish(); await c.undo.clear();
    const count = (r) => ses.sets.filter((x) => x.result === r).length;
    if (e.S.workouts > n) await c.workouts.put({ id: ses.id, started: ses.started, ended: now(), week: ses.week, day: ses.day,
      summary: { damage: ses.damage, gold: ses.gold, xp: ses.xp, kills: ses.kills, loot: ses.loot, done: count("done"), failed: count("fail"), total: ses.sets.length, quests: ses.quests.filter((q) => q.sets.every((x) => x.result === "done")).length } });
    await logWeek(c, e.S, week); await save(c, e.S); return done(c, e.events, ses);
  }),
  "skip-day": () => tx(async (c) => { const e = await need(c), week = e.S.week; e.skipDay(); await logWeek(c, e.S, week); await save(c, e.S); return done(c, e.events); }),
  reroll: (b) => { let pick = b.move || null; return change((e) => { pick ??= e.rerollPick(b.quest); e.reroll(b.quest, pick); }); },
  "quest-weight": (b) => change((e) => e.questWeight(b.quest, b.weight)),
  "quest-tune": (b) => change((e) => e.questTune(b.quest, b.rung, b.target)),
  warmup: (b) => change((e) => { inSession(e, b.session, "That workout has ended. Reload the page."); e.logWarmup(b.index, b.skip); }),
  break: (b) => { let ch = []; const at = Date.now(); return change((e) => (ch = e.answerBreak(b.lower, at)), () => ch); },
  equip: (b) => change((e) => e.equip(b.id)), unequip: (b) => change((e) => e.unequip(b.id)), pet: (b) => change((e) => e.setPet(b.id)), buy: (b) => change((e) => e.buy(b.id)), drink: (b) => change((e) => e.drink(b.id)),
  settings: (b) => change((e) => e.setSettings(b)),
  tm: (b) => { let old = null; return change((e) => { old ??= e.S.tm[b.lift]; e.setTm(b.lift, b.tm); }, (s) => [{ lift: b.lift, old, new: s.tm[b.lift], reason: "Set by hand" }]); },
  unit: (b) => { let old; return change((e) => { old = { ...e.S.tm }; if (e.u !== b.unit) for (const l of LIFTS) old[l] = +(old[l] * (b.unit === "kg" ? KG : 1 / KG)).toFixed(2); e.setUnit(b.unit); }, (s) => LIFTS.map((l) => ({ lift: l, old: old[l], new: s.tm[l], reason: `Switched to ${b.unit}` }))); },
  /** Replaces everything with a backup file. The file is checked completely first. */
  restore: async (b) => {
    const f = parseBackup(b.text);
    return tx(async (c) => {
      for (const n of STORES) await c[n].clear(); await c.save.put(f.save[0], 1); await c.meta.put({ at: now(), workouts: f.save[0].state.workouts }, "backup");
      for (const [n, rows] of [["sets", f.sets], ["tms", f.trainingMaxes], ["workouts", f.workouts]]) await Promise.all(rows.map((r) => c[n].put(r))); return done(c);
    });
  },
  "backed-up": () => tx(async (c) => { const e = await need(c); await c.meta.put({ at: now(), workouts: e.S.workouts }, "backup"); return done(c); }),
  erase: () => tx(async (c) => { for (const n of STORES) await c[n].clear(); return done(c); }),
};
export const get = (name) => GET[name]();
export const post = (name, body = {}) => POST[name](body);
