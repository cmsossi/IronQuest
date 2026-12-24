// Checks the rules, kilograms, equipment, unit switching, backup files and saving. Uses its own database, never the real save.
import { Engine, GameError, KG, UNITS, defaults, levelOf, view, xpFor } from "../docs/engine.js";
import { DAYS, ITEM, ITEMS, LIFTS, MOBS, MOVE, SLOTS } from "../docs/content.js";
import { parseBackup } from "../docs/backup.js";
import { get, post, useDatabase } from "../docs/store.js";

export const lines = []; let bad = 0;
const is = (ok, what) => { if (!ok) bad++; lines.push((ok ? "PASS  " : "FAIL  ") + what); };
const plain = (v) => JSON.stringify(v, (_, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x));   // field order doesn't matter
const same = (a, b, what) => { const x = plain(a), y = plain(b); let i = 0; while (i < x.length && x[i] === y[i]) i++; is(x === y, what + (x === y ? "" : `: got ...${x.slice(Math.max(0, i - 40), i + 80)}, wanted ...${y.slice(Math.max(0, i - 40), i + 80)}`)); };
const fails = (f) => { try { f(); return null; } catch (e) { if (e instanceof GameError) return e.message; throw e; } };
const MAX = { lb: { bench: 225, press: 135, squat: 315, deadlift: 405 }, kg: { bench: 100, press: 60, squat: 140, deadlift: 180 } };
const make = (unit = "lb", max = {}, gear = {}) => new Engine(Engine.create("T", { ...MAX[unit], ...max }, { ...defaults(unit), ...(unit === "lb" ? { maxLoad: 350, dbMax: 85 } : {}), ...gear }));
/** One week. amrap: reps on the 1+ set (0 fails it, null skips it). quest: true for a completed quest set. */
function week(e, amrap = () => 3, quest = () => true, quests = 3) {
  for (let d = 0; d < 5; d++) {
    e.start(); const s = e.S.session;
    s.sets.forEach((x, i) => { const a = x.kind === "main" && x.target === 1 ? amrap(x.lift) : x.target; e.logSet(null, i, a === null ? "skip" : a < x.target ? "fail" : "done", a); });
    for (let k = 0; k < quests; k++) for (let i = 0; i < 3; i++) quest() ? e.logSet(k, i, "done", null) : e.logSet(k, i, "fail", 0);
    e.finish(); e.events = [];
  }
}
const loadable = (w, c) => w >= c.bar && w <= c.maxLoad && Math.abs((w - c.bar) / c.step - Math.round((w - c.bar) / c.step)) < 1e-6;

export async function rules() {
  same([xpFor(99), xpFor(92), levelOf(1154)], [13034431, 6517253, 10], "RuneScape XP table");
  let e = make(); e.start(); same(e.S.tm, { bench: 205, press: 125, squat: 285, deadlift: 365 }, "Pounds: training maxes"); same(e.S.session.sets.slice(0, 9).map((x) => x.weight), [135, 155, 175, 175, 175, 165, 155, 145, 135], "Pounds: bench day weights");

  // --- kilograms ---
  e = make("kg"); same(e.S.tm, { bench: 90, press: 55, squat: 127.5, deadlift: 162.5 }, "Kilograms: training maxes round up to 2.5");
  e.start(); same(e.S.session.sets.slice(0, 9).map((x) => x.weight), [57.5, 67.5, 77.5, 77.5, 77.5, 72.5, 67.5, 62.5, 57.5], "Kilograms: bench day weights"); same(e.S.session.warmups.map((x) => x.weight), [35, 45], "Kilograms: warm-ups");
  for (const [r, up] of [[3, [2.5, 2.5]], [5, [2.5, 5]], [6, [5, 7.5]]]) { e = make("kg"); week(e, () => r); same([e.S.tm.bench - 90, e.S.tm.squat - 127.5], up, `Kilograms: ${r} reps adds ${up.join(" and ")} (bench and squat)`); is(e.S.lastWeek[0].reason.endsWith(` +${up[0]} kg`), `Kilograms: reason reads "${e.S.lastWeek[0].reason}"`); }
  e = make("kg"); week(e, () => 0); same([e.S.tm.bench, e.S.tm.squat], [85, 120], "Kilograms: a missed 1+ set backs off 5%");
  e = make("kg"); e.start(); e.reroll(0, "db_incline"); e.questWeight(0, 20); for (let v = 0; v < 5; v++) { if (v) { e.S.session = null; e.start(); e.S.session.quests[0] = e.makeQuest("db_incline"); } for (let i = 0; i < 3; i++) e.logSet(0, i, "done", null); }
  same([e.S.moves.db_incline.weight, e.S.moves.db_incline.target, e.S.session.quests[0].next], [22.5, 8, "Next time: 22.5 kg, 3 x 8"], "Kilograms: 3x12 done moves up one dumbbell");
  is(/kg/.test(fails(() => make("kg", { bench: 5 }))), "Kilograms: a max below the bar is refused, in kg");

  // --- equipment ---
  for (const [unit, bar, step] of [["lb", 33, 5], ["lb", 35, 10], ["lb", 45, 2.5], ["kg", 15, 2.5], ["kg", 20, 1], ["kg", 7.5, 5]]) {
    e = make(unit, {}, { bar, step }); let ok = true; for (let w = 0; w < 3; w++) { for (let d = 0; d < 5; d++) { e.start(); ok &&= [...e.S.session.sets, ...e.S.session.warmups].every((x) => loadable(x.weight, e.S.settings)); e.S.session = null; e.skipDay(); } } is(ok, `${bar} ${unit} bar in ${step}s: every weight can be loaded`);
  }
  e = make("lb", { squat: 700, deadlift: 800 }); e.start(); is(e.tmCap === 365 && e.S.tm.squat === 365 && e.S.session.sets.every((x) => x.weight <= 350), "Nothing above the plate limit is prescribed");
  for (const [bench, pullBar] of [[false, false], [false, true], [true, false]]) { e = make("lb", {}, { bench, pullBar }); let ok = true; for (let w = 0; w < 14; w++) { week(e); ok &&= Object.values(e.S.board).every((b) => b.length === 3 && b.every((x) => MOVE.has(x.move) && (bench || !MOVE.get(x.move).bench) && (pullBar || !MOVE.get(x.move).pullBar)) && new Set(b.map((x) => x.move)).size === 3); } is(ok, `Bench ${bench ? "yes" : "no"}, pull-up bar ${pullBar ? "yes" : "no"}: every day has three quests that fit, for 14 weeks`); }
  for (const [k, v] of [["bar", 0], ["step", 0], ["maxLoad", 40], ["dbMax", 1], ["rest", 5], ["bar", NaN], ["dbStep", "5"]]) { e = make(); is(fails(() => e.setSettings({ ...e.S.settings, [k]: v })) !== null, `Settings: ${k} ${JSON.stringify(v)} is refused`); }

  // --- switching units ---
  e = make(); week(e, () => 6); const before = structuredClone(e.S); e.setUnit("kg"); const s = e.S; same(s.settings, { bar: 20, step: 2.5, maxLoad: 157.5, dbMin: 2.5, dbMax: 37.5, dbStep: 2.5, bench: true, pullBar: true, warmups: true, rest: 120, autoRest: true, sound: true, unit: "kg" }, "Pounds to kilograms: equipment");
  is(LIFTS.every((l) => Math.abs(s.tm[l] - before.tm[l] * KG) <= 1.26 && s.tm[l] % 2.5 === 0), `Pounds to kilograms: training maxes ${LIFTS.map((l) => `${before.tm[l]} to ${s.tm[l]}`).join(", ")}`);
  is(Object.entries(s.moves).every(([id, m]) => !["db", "bar"].includes(MOVE.get(id).kind) || Math.abs(m.weight - before.moves[id].weight * KG) <= 1.26), "Pounds to kilograms: quest weights move to the nearest dumbbell or plate"); same([s.xp, s.gold, s.owned, s.kills], [before.xp, before.gold, before.owned, before.kills], "Pounds to kilograms: levels, gold and gear stay"); is(s.lastWeek === null && before.lastWeek.length === 4, "Pounds to kilograms: last week's results card is cleared");
  let ok = true; for (const [a, b] of [["lb", "kg"], ["kg", "lb"]]) for (let i = 0; i < 400; i++) {
    const L = UNITS[a].lim, r = (lo, hi, st) => lo + Math.floor((Math.random() * (hi - lo)) / st) * st, bar = r(...L.bar, 0.5), dbMin = r(...L.dbMin, 0.5), g = { bar, step: r(...L.step, 0.5), maxLoad: r(bar + L.room, L.load, 0.5), dbMin, dbStep: r(...L.dbStep, 0.5), dbMax: r(dbMin, L.db, 0.5) };
    e = make(a, { bench: Math.max(bar, MAX[a].bench), press: Math.max(bar, MAX[a].press), squat: Math.max(bar, MAX[a].squat), deadlift: Math.max(bar, MAX[a].deadlift) }, g); e.setUnit(b); if (fails(() => e.setSettings(e.S.settings)) || LIFTS.some((l) => e.S.tm[l] < e.S.settings.bar || e.S.tm[l] > e.tmCap)) { ok = false; lines.push("      " + JSON.stringify([g, e.S.settings, e.S.tm])); break; }
    e.start(); if (e.S.session.sets.some((x) => !loadable(x.weight, e.S.settings) && x.weight !== e.S.settings.maxLoad)) { ok = false; lines.push("      load " + JSON.stringify([e.S.settings, e.S.session.sets.map((x) => x.weight)])); break; }
  } is(ok, "800 random sets of equipment stay valid after switching, and every weight can be loaded");
  e = make(); e.start(); is(/Finish/.test(fails(() => e.setUnit("kg"))), "Units can't change in the middle of a workout");
}

export async function pace() {
  for (const unit of ["lb", "kg"]) {
    let w50 = 0, w99 = 0, mobs = 0, bosses = 0; const runs = 3;
    for (let r = 0; r < runs; r++) {
      const e = make(unit); let a = 0, b = 0;
      for (let w = 1; w <= 125 && !b; w++) {
        week(e, () => 1 + Math.floor(Math.random() * 4), () => Math.random() > 0.05, 2 + Math.floor(Math.random() * 2));
        for (const g of SLOTS) { const best = e.S.owned.map((i) => ITEM.get(i)).filter((i) => i.slot === g && i.req <= e.combat).sort((x, y) => y.str - x.str)[0]; if (best) e.equip(best.id); }
        for (const i of ITEMS.filter((i) => i.source === "shop" && i.req <= e.combat && !e.S.owned.includes(i.id)).reverse()) if (e.S.gold >= i.price && i.str > (ITEM.get(e.S.equipped[i.slot])?.str ?? 0)) e.buy(i.id);
        if (!a && e.level("bench") >= 50) a = w; if (e.level("bench") >= 99) b = w;
      }
      w50 += a / runs; w99 += (b || 999) / runs; mobs += MOBS.reduce((n, m) => n + (e.S.kills[m.id] ?? 0), 0) / e.S.workouts / runs; bosses += e.S.workouts / DAYS.flatMap((d) => d.bosses).reduce((n, x) => n + (e.S.kills[x.id] ?? 0), 0) / runs;
    }
    is(w50 >= 10 && w50 <= 16 && w99 >= 92 && w99 <= 116 && mobs >= 2 && mobs <= 5.5 && bosses >= 1.6 && bosses <= 3.2, `Pace in ${unit}: bench 50 at week ${w50.toFixed(1)}, 99 at week ${w99.toFixed(1)}, ${mobs.toFixed(1)} monsters a workout, a boss every ${bosses.toFixed(1)}`);
  }
}

export async function files() {
  const wipe = (n) => new Promise((ok) => { const r = indexedDB.deleteDatabase(n); r.onsuccess = r.onerror = r.onblocked = ok; }), name = "ironquest-rules-" + Math.random().toString(36).slice(2); useDatabase(name);
  const error = async (n, b) => { try { await post(n, b); return null; } catch (e) { if (e instanceof GameError) return e.message; throw e; } };
  try {
    is((await get("state")).created === false, "A new browser starts with no character"); is(await error("start") === "Create your character first.", "Nothing works before there is a character");
    await post("create", { name: "<b>Ann</b>", max: MAX.lb, settings: defaults("lb") }); is(/already/.test(await error("create", { name: "B", max: MAX.lb })), "A second character can't replace the first");
    await post("start"); let st = await get("state"); const id = st.session.id;
    const two = await Promise.allSettled([post("set", { session: id, quest: null, index: 0, result: "done", reps: null }), post("set", { session: id, quest: null, index: 0, result: "done", reps: null })]); is(two.filter((x) => x.status === "fulfilled").length === 1, "The same set sent twice at once counts once");
    for (let i = 1; i < 12; i++) await post("set", { session: id, quest: null, index: i, result: i === 4 ? "fail" : "done", reps: i === 4 ? 1 : null }); await post("set", { session: id, quest: 0, index: 0, result: "done", reps: null });
    // --- backup and restore, in the middle of a workout ---
    const file = JSON.stringify(await get("export")), was = await get("state"); await post("erase"); is((await get("state")).created === false && (await get("export").catch(() => null)) !== undefined, "Start over clears everything");
    await post("restore", { text: file }); const now = await get("state"), strip = ({ now: _, undo, backup, ...x }) => x; same(strip(now), strip(was), "A backup taken mid-workout comes back the same"); is(now.backup !== null && now.undo === false, "Undo history is not part of a backup");
    same(JSON.parse(file).sets, (await get("export")).sets, "Every logged set comes back"); is(JSON.parse(file).save[0].state.rng === (await get("export")).save[0].state.rng, "The random state comes back exactly");
    await post("set", { session: id, quest: null, index: 12, result: "done", reps: null }); is((await get("export")).sets.length === JSON.parse(file).sets.length + 1, "Logging goes on after a restore");
    // --- unit switch in history ---
    await post("finish", { session: id }); await post("unit", { unit: "kg" }); const h = await get("history"), last = h.tm.slice(-4); is(last.every((x) => x.reason === "Switched to kg" && x.new % 2.5 === 0) && h.tm.slice(0, 4).every((x, i) => Math.abs(x.new - [205, 125, 285, 365][i] * KG) < 0.06), "Older history shows in the new unit");
    // --- a backup from the server version ---
    const home = await fetch("data/home-test.json").then((r) => (r.ok ? r.text() : null)); if (home) { await post("restore", { text: home }); const s = await get("state"), raw = JSON.parse(home).save[0].state; if ((raw.version ?? 0) < 2) raw.board["3"][1] = { move: "pullup", since: raw.week };   // both versions add pull-ups when they open an older save
      same([s.name, s.week, s.day, s.tm, s.gold, s.board, s.settings.unit, (await get("export")).save[0].state.rng], [raw.name, raw.week, raw.day, raw.tm, raw.gold, raw.board, "lb", /"rng":\s*(\d+)/.exec(home)[1]], "The home version's own export restores"); }
    // --- damaged files ---
    const good = await get("export").then(JSON.stringify); for (const [n, t] of [["empty", ""], ["not JSON", "hello"], ["another app's", '{"app":"Other"}'], ["cut off", file.slice(0, -200)], ["null", "null"], ["list", "[]"]]) is(/damaged/.test(await error("restore", { text: t })), `Refused: ${n} file`); is(JSON.stringify((await get("export")).save) === JSON.stringify(JSON.parse(good).save), "A refused file changes nothing");
    let tried = 0, refused = 0, broke = null; const base = JSON.parse(file), walk = (o, p = []) => Object.entries(o).flatMap(([k, v]) => [[...p, k], ...(v && typeof v === "object" ? walk(v, [...p, k]) : [])]); base.sets = base.sets.slice(0, 2); base.trainingMaxes = base.trainingMaxes.slice(0, 1);
    for (const path of walk(base)) for (const v of ["<img src=x onerror=alert(1)>", -1, 1.5, 1e300, null, undefined, {}, [], true, "__proto__"]) {
      const c = structuredClone(base); let o = c; for (const k of path.slice(0, -1)) o = o[k]; if (v === undefined) delete o[path.at(-1)]; else o[path.at(-1)] = v; tried++; let f;
      try { f = parseBackup(JSON.stringify(c)); } catch (e) { if (!(e instanceof GameError)) { broke = `${path.join(".")} = ${JSON.stringify(v)}: ${e}`; break; } refused++; continue; }
      try { const s = f.save[0].state, w = view(s, false), text = (x, p = "") => (typeof x === "string" && x.includes("<img") ? [p] : x && typeof x === "object" ? Object.entries(x).flatMap(([k, y]) => text(y, k)) : []); if (w.session) { const g = new Engine(s), i = s.session.sets.findIndex((x) => x.result == null); g.logSet(null, i, "skip", null); g.finish(); g.start(); } const odd = text(f).filter((k) => !["name", "reason", "next", "move", "kills", "loot"].includes(k) && !/^\d+$/.test(k)); if (odd.length) broke = `${path.join(".")}: markup kept in ${odd}`; }
      catch (e) { broke = `${path.join(".")} = ${JSON.stringify(v)}: accepted, then ${e.stack}`; } if (broke) break;
    }
    is(!broke && refused > tried / 2, `${tried} tampered files: ${refused} refused, the rest play normally${broke ? ". PROBLEM: " + broke : ""}`);
  } finally { useDatabase("unused"); await wipe(name); }
}
export const done = () => lines.push(bad ? `${bad} FAILED` : "ALL PASSED");

