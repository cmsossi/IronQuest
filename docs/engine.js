// All rules. Works on a plain save object in memory; storage and undo live in store.js.
// This is a port of the server version's Engine.cs: the same save, random state and actions give the same result.
import { LIFTS, LIFT_NAMES, DAYS, MOVES, MOBS, ITEMS, POTIONS, PETS, TROPHIES, TIER_REQ, ITEM, MOVE, PET, POTION } from "./content.js";

export class GameError extends Error {}
const bad = (m) => { throw new GameError(m); };
const get = (o, k, d = 0) => (Object.hasOwn(o, k) ? o[k] : d);
const sum = (l) => l.reduce((a, b) => a + b, 0);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const n0 = (v) => Math.round(v).toLocaleString("en-US");
export const fmt = (v) => String(+(+v).toFixed(2));

// .NET rounding, so both versions agree on halves.
const even = (x) => (Math.abs(x % 1) === 0.5 ? 2 * Math.round(x / 2) : Math.round(x));
const away = (x) => Math.trunc(x + Math.sign(x) * 0.49999999999999994);
const r6 = (x) => even(x * 1e6) / 1e6;

/** Pounds and kilograms. inc is the program's basic increase; the rest are starting settings and limits. */
export const UNITS = {
  lb: { inc: 5, max: 1200, plates: [45, 35, 25, 10, 5, 2.5, 1.25], gear: { bar: 45, step: 5, maxLoad: 600, dbMin: 5, dbMax: 100, dbStep: 5 }, lim: { bar: [10, 100], step: [1, 20], room: 20, load: 1500, dbMin: [1, 100], dbStep: [1, 25], db: 250 } },
  kg: { inc: 2.5, max: 550, plates: [25, 20, 15, 10, 5, 2.5, 1.25, 0.5, 0.25], gear: { bar: 20, step: 2.5, maxLoad: 270, dbMin: 2.5, dbMax: 50, dbStep: 2.5 }, lim: { bar: [5, 45], step: [0.5, 10], room: 10, load: 680, dbMin: [0.5, 45], dbStep: [0.5, 12], db: 115 } },
};
export const KG = 0.45359237;
export const defaults = (unit = "lb") => ({ ...UNITS[unit].gear, bench: true, pullBar: true, warmups: true, rest: 120, autoRest: true, sound: true, unit });

// ---------- experience ----------
const XP = [0, 0]; { let pts = 0; for (let l = 1; l < 99; l++) { pts += Math.floor(l + 300 * 2 ** (l / 7)); XP[l + 1] = Math.floor(pts / 4); } }
export const xpFor = (level) => XP[clamp(level, 1, 99)];
export const levelOf = (xp) => { let l = 1; while (l < 99 && XP[l + 1] <= xp) l++; return l; };
/** XP a full week of one skill is worth at a level. Tuned for level 50 near week 13 and 99 near week 104. */
const weeklyXp = (level) => 980 * Math.exp(0.0572 * level);
const QUESTS_PER_WEEK = 12, QUEST_MULT = 0.8, ROTATE_WEEKS = 4, BREAK_DAYS = 14;

const top2 = (d) => Math.max(...d.secondSets.map((x) => x.pct));
const effort = (x, main, top, reps) => reps * (main ? x.pct : (x.pct / top) * 0.8) ** 2;
const WEEK_EFFORT = Object.fromEntries(LIFTS.map((l) => [l, 0]));
for (const d of DAYS) {
  for (const x of d.mainSets) WEEK_EFFORT[d.main] += effort(x, true, 1, x.plus ? x.reps + (x.reps === 1 ? 2 : 1) : x.reps);
  for (const x of d.secondSets) WEEK_EFFORT[d.secondLift] += effort(x, false, top2(d), x.reps);
}
/** The 1+ set is the special attack; the volume day has none, so its last "+" set is. */
const isSpecial = (d, i) => (d.mainSets.some((x) => x.reps === 1) ? d.mainSets[i].reps === 1 : d.mainSets[i].plus);
const setMult = (x, main, top, special) => (!main ? 0.9 - (top - x.pct) : special && x.reps > 1 ? 0.4 : x.pct / 0.8);
const hitCap = (level, bonus, mult) => Math.max(1, Math.floor((1.5 + ((level + 8) * (bonus + 64)) / 320) * mult));
const RANKS = ["", "Risen ", "Vengeful ", "Ancient ", "Eternal "];
const slotsFor = (group) => (group === "legs" ? ["main", "core", "small"] : ["main", "pull", "small"]);
const moveName = (m, rung) => (m.ladder ? m.ladder[clamp(rung, 0, m.ladder.length - 1)] : m.name);
const sellValue = (i) => ({ shop: Math.max(5, Math.trunc(i.price / 3)), drop: i.tier === 4 ? 900 : 2200, rare: 600, epic: 5000 })[i.source] ?? 2500;
const loaded = (m) => m.kind === "db" || m.kind === "bar";
export const started = (q) => q.sets.some((x) => x.result != null);
export const finished = (q) => q.sets.every((x) => x.result != null);
const ran = (x) => x.result === "done" || x.result === "fail";
/** Epley estimate. Past 10 reps it runs away, so extra reps stop counting. */
export const e1rm = (weight, reps) => (reps <= 1 ? weight : weight * (1 + Math.min(reps, 10) / 30));

/** Brings an older save up to date. Runs on every load, so it must be repeatable. */
export function upgrade(s) {
  s.settings.unit ??= "lb";
  if ((s.version ?? 0) < 2) {
    s.version = 2;
    if (s.settings.pullBar && s.board["3"] && Object.values(s.board).flat().every((x) => x.move !== "pullup")) s.board["3"][1] = { move: "pullup", since: s.week };
  }
  return s;
}
const newRng = () => { const a = crypto.getRandomValues(new BigUint64Array(1)); return String(a[0] | 1n); };

export class Engine {
  constructor(s) { this.S = s; this.events = []; }
  ev(type, o = {}) { this.events.push({ type, text: "", value: 0, hp: 0, maxHp: 0, id: "", rarity: "", foe: null, ...o }); }

  // ---------- random: the state lives in the save, so undo then redo gives the same rolls ----------
  // It needs 64 bits, more than a JavaScript number holds, so it is kept as text.
  rand() {
    let x = BigInt(this.S.rng); x ^= x >> 12n; x = BigInt.asUintN(64, x ^ (x << 25n)); x ^= x >> 27n; this.S.rng = String(x);
    return Number(BigInt.asUintN(64, x * 0x2545F4914F6CDD1Dn) >> 11n) / 2 ** 53;
  }
  roll(lo, hi) { return lo + Math.trunc(this.rand() * (hi - lo + 1)); }
  chance(p) { return this.rand() < p; }

  // ---------- levels, gear, damage ----------
  get unit() { return UNITS[this.S.settings.unit]; }
  get u() { return this.S.settings.unit; }
  level(skill) { return levelOf(get(this.S.xp, skill)); }
  get combat() { return Math.floor(this.level("hitpoints") * 0.25 + (sum(LIFTS.map((l) => this.level(l))) / 4) * 0.85 + this.level("slayer") * 0.1728); }
  gear() { const g = { str: 0, xp: 0, luck: 0 }; for (const id of Object.values(this.S.equipped)) { const i = ITEM.get(id); if (i) { g.str += i.str; g.xp += i.xp; g.luck += i.luck; } } return g; }
  maxHit(skill, mult = 1) { return hitCap(this.level(skill), this.gear().str, mult * (this.S.session?.potion === "strength" ? 1.15 : 1)); }
  giveXp(skill, amount) {
    amount *= 1 + this.gear().xp / 100 + (this.S.session?.potion === "study" ? 0.1 : 0);
    this.addXp(skill, Math.max(1, even(amount))); this.addXp("hitpoints", Math.max(1, even(amount / 4)));
  }
  addXp(skill, n) {
    const S = this.S, before = this.level(skill); S.xp[skill] = Math.min(200_000_000, get(S.xp, skill) + n);
    if (S.session) S.session.xp[skill] = get(S.session.xp, skill) + n;
    this.ev("xp", { value: n, id: skill }); const after = this.level(skill);
    if (after > before) this.ev("level", { text: LIFT_NAMES[skill], value: after, id: skill });
  }
  // Monster health follows what a typical player of this level would deal.
  expectedHit(skill, mult) { return (1 + hitCap(this.level(skill), 0.7 * this.combat, mult)) / 2; }
  expectedMain(d) { return sum(d.mainSets.map((x, i) => (isSpecial(d, i) ? this.expectedHit(d.main, setMult(x, true, 1, true)) * (x.reps + (x.reps === 1 ? 2 : 1)) : this.expectedHit(d.main, setMult(x, true, 1, false))))); }
  expectedSecond(d) { return sum(d.secondSets.map((x) => this.expectedHit(d.secondLift, setMult(x, false, top2(d), false)))); }

  // ---------- monsters ----------
  spawnMob(d) {
    const c = this.combat; let pool = MOBS.filter((m) => m.level <= c).slice(-4); if (!pool.length) pool = [MOBS[0]];
    const m = pool[Math.floor(Math.sqrt(this.rand()) * pool.length)];   // leans toward the toughest unlocked
    const hp = Math.max(4, even((this.expectedMain(d) / 3.3) * (0.85 + this.rand() * 0.3)));
    return { id: m.id, name: m.name, boss: false, level: Math.max(m.level, c), hp, maxHp: hp };
  }
  /** The boss a day is on. It stays until it dies, then one of the day's other bosses takes over. */
  bossOf(day) { const all = DAYS[day].bosses, id = this.S.dayBoss[day]; return all.find((b) => b.id === id) ?? all[0]; }
  nextBoss(day, dead) { const others = DAYS[day].bosses.filter((b) => b.id !== dead); this.S.dayBoss[day] = others[this.roll(0, others.length - 1)].id; }
  spawnBoss(d, b) {
    const kills = get(this.S.kills, b.id), hp = Math.max(20, even((this.expectedSecond(d) + 5 * this.expectedHit("slayer", QUEST_MULT)) * 2.3)), rank = RANKS[Math.min(RANKS.length - 1, Math.trunc(kills / 3))];
    return { id: b.id, name: rank && b.name.startsWith("The ") ? "The " + rank + b.name.slice(4) : rank + b.name, boss: true, level: this.combat + 10, hp, maxHp: hp };
  }
  /** Small monsters during the main lift, then that day's boss. */
  target() {
    const ses = this.ses();
    if (!ses.sets.some((x) => x.kind === "main" && x.result == null) && !ses.bossDown) { const b = this.S.bosses[this.bossOf(ses.day).id]; if (b) return b; }
    return (this.S.mob ??= this.spawnMob(DAYS[ses.day]));
  }
  hit(dmg) {
    const S = this.S, ses = this.ses(), foe = this.target(); dmg = Math.min(dmg, foe.hp); foe.hp -= dmg; ses.damage += dmg;
    this.ev("hit", { value: dmg, hp: foe.hp, maxHp: foe.maxHp, id: foe.id }); if (foe.hp > 0) return;
    S.kills[foe.id] = get(S.kills, foe.id) + 1; ses.kills.push(foe.name); this.ev("kill", { text: foe.name, id: foe.id, rarity: foe.boss ? "boss" : "" });
    if (foe.boss) { delete S.bosses[foe.id]; ses.bossDown = true; this.bossLoot(foe.id); this.nextBoss(ses.day, foe.id); } else { S.mob = null; this.gold(this.goldBase); this.sideRolls(1); }
    this.ev("foe", { foe: { ...this.target() } });
  }

  // ---------- loot ----------
  get luck() { return (1 + this.gear().luck / 100) * (this.S.session?.potion === "luck" ? 1.5 : 1); }
  get goldBase() { return 6 + 0.7 * this.combat; }
  addGold(n) { this.S.gold += n; if (this.S.session) this.S.session.gold += n; }
  gold(n) { const v = Math.max(1, even(n * (0.75 + this.rand() * 0.5))); this.addGold(v); this.ev("gold", { text: `${n0(v)} gold`, value: v }); }
  loot(id, rarity) {
    const S = this.S, it = ITEM.get(id); let name; S.log[id] = get(S.log, id) + 1;
    if (it) {
      name = it.name;
      if (S.owned.includes(id)) { const v = sellValue(it); this.addGold(v); this.ev("loot", { text: `${name} (duplicate, sold for ${n0(v)})`, id, rarity }); S.session?.loot.push(name + " (sold)"); return; }
      S.owned.push(id);
    } else if (id.startsWith("potion_")) { const p = id.slice(7); S.potions[p] = get(S.potions, p) + 1; name = POTION.get(p).name; } else name = PET.get(id).name + " (pet)";
    S.session?.loot.push(name); this.ev("loot", { text: name, id, rarity });
  }
  pickItem(pool, rarity) {
    const missing = pool.filter((i) => !this.S.owned.includes(i.id)); if (missing.length && this.chance(0.6)) pool = missing;   // gentle duplicate protection
    this.loot(pool[this.roll(0, pool.length - 1)].id, rarity);
  }
  gearDrop() { const c = this.combat; let best = 0; TIER_REQ.forEach((r, t) => { if (r <= c) best = t; }); if (best > 0 && this.chance(0.35)) best--; this.pickItem(ITEMS.filter((i) => i.tier === best && (i.source === "shop" || i.source === "drop")), "gear"); }
  table(source, rarity) { this.pickItem(ITEMS.filter((i) => i.source === source), rarity); }
  potionDrop() { this.loot("potion_" + POTIONS[this.roll(0, 2)].id, "potion"); }
  sideRolls(scale) {
    const l = this.luck * scale;
    if (this.chance(l / 9)) this.gearDrop(); if (this.chance(l / 12)) this.potionDrop(); if (this.chance(l / 110)) this.table("rare", "rare"); if (this.chance(l / 450)) this.table("epic", "epic");
    if (!Object.hasOwn(this.S.log, "pet_cockerel") && this.chance(l / 500)) this.loot("pet_cockerel", "pet");
  }
  bossLoot(boss) {
    this.gold(this.goldBase * 8); this.gearDrop(); this.sideRolls(1.5); if (this.chance(this.luck / 13)) this.table(boss, "unique");
    const pet = PETS.find((p) => p.source === boss).id; if (!Object.hasOwn(this.S.log, pet) && this.chance(this.luck / 90)) this.loot(pet, "pet");
  }

  // ---------- weights ----------
  get tmCap() { const c = this.S.settings; return Math.floor(c.maxLoad / 0.95 / c.step) * c.step; }
  /** The nearest weight the bar can hold: the bar plus whole jumps. */
  barLoad(raw) { const c = this.S.settings, off = c.bar % c.step, w = Math.max(c.bar, away((raw - off) / c.step) * c.step + off); return w > c.maxLoad ? [c.maxLoad, true] : [w, false]; }
  range(m) { const c = this.S.settings; return m.kind === "bar" ? [c.bar, c.maxLoad, c.step] : [c.dbMin, c.dbMax, c.dbStep]; }
  snap(m, w) { const [lo, hi, st] = this.range(m); return clamp(lo + away((w - lo) / st) * st, lo, hi); }

  // ---------- setup ----------
  static create(name, max, settings = defaults()) {
    name = (name ?? "").trim().slice(0, 20) || "Adventurer";
    const s = { version: 2, name, start1Rm: {}, tm: {}, stall: {}, weekLifts: {}, xp: {}, gold: 25, week: 1, day: 0, nextSession: 1, workouts: 0, session: null, mob: null, bosses: {}, dayBoss: {},
      owned: ["bronze_weapon"], equipped: { weapon: "bronze_weapon" }, potions: {}, log: { bronze_weapon: 1 }, kills: {}, pet: null, board: {}, moves: {}, settings: defaults(settings.unit),
      bestE1Rm: {}, records: {}, lastWorkoutAt: null, breakAnswered: null, lastWeek: null, lastWeekNo: 0, rng: newRng() };
    const e = new Engine(s), { inc, max: most } = e.unit; e.setSettings(settings); const lo = s.settings.bar;
    for (const l of LIFTS) {
      const m = max[l]; if (!Number.isFinite(m) || m < lo || m > most) bad(`Enter a max for ${LIFT_NAMES[l]} between ${fmt(lo)} and ${n0(most)} ${e.u}.`);
      s.start1Rm[l] = m; s.tm[l] = clamp(Math.ceil(r6((m * 0.9) / inc)) * inc, lo, e.tmCap); s.xp[l] = 0; s.stall[l] = 0; s.weekLifts[l] = { fails: 0, amrap: null };
    }
    s.xp.slayer = 0; s.xp.hitpoints = xpFor(10); DAYS.forEach((_, d) => e.fillBoard(d)); return s;
  }

  // ---------- quest board ----------
  pool(day, slot) {
    const g = DAYS[day].group, want = slotsFor(g)[slot], c = this.S.settings;
    return MOVES.filter((m) => m.groups.includes(g) && (c.bench || !m.bench) && (c.pullBar || !m.pullBar) && (m.slot === want || (g === "back" && slot === 2 && m.slot === "core")));
  }
  lastWeekOf(id) { return this.S.moves[id]?.lastWeek ?? 0; }
  /** Least recently used first, avoiding what other days are already offering. */
  pick(day, slot, not = null) {
    const used = new Set(Object.values(this.S.board).flat().filter(Boolean).map((b) => b.move)); let pool = this.pool(day, slot).filter((m) => m.id !== not); if (!pool.length) return not;
    const fresh = pool.filter((m) => !used.has(m.id)), here = (this.S.board[day] ?? []).filter(Boolean).map((b) => b.move);
    if (fresh.length) pool = fresh; else { const other = pool.filter((m) => !here.includes(m.id)); pool = other.length ? other : [pool[0]]; }
    const oldest = Math.min(...pool.map((m) => this.lastWeekOf(m.id))); pool = pool.filter((m) => this.lastWeekOf(m.id) === oldest);
    return pool[this.roll(0, pool.length - 1)].id;
  }
  fillBoard(day) {
    const b = (this.S.board[day] ??= [null, null, null]);
    for (let i = 0; i < 3; i++) if (!b[i] || this.S.week - b[i].since >= ROTATE_WEEKS || this.pool(day, i).every((m) => m.id !== b[i].move)) b[i] = { move: this.pick(day, i, b[i]?.move), since: this.S.week };
  }
  suggest(m) {
    if (Object.hasOwn(this.S.moves, m.id)) return this.S.moves[m.id];
    const st = this.range(m)[2], w = loaded(m) ? this.snap(m, Math.floor((this.S.tm[m.lift] * m.factor) / st) * st) : 0;
    return { weight: w, target: m.lo, rung: ["pushup", "leg_raise", "pullup"].includes(m.id) ? 1 : 0, failStreak: 0, lastWeek: 0, times: 0 };
  }
  makeQuest(id) {
    const m = MOVE.get(id), st = this.suggest(m), weight = loaded(m) ? this.snap(m, st.weight) : 0, name = moveName(m, st.rung);
    return { move: m.id, name, kind: m.kind, weight, target: st.target, rung: m.ladder ? st.rung : null, first: !Object.hasOwn(this.S.moves, m.id), next: null,
      sets: [0, 1, 2].map(() => ({ kind: "quest", name, lift: "slayer", pct: 0, weight, target: st.target, plus: false, special: false, capped: false, result: null, reps: null, damage: 0 })) };
  }
  /** Reps first, then weight (or a harder variation). Two failed visits in a row step back down. */
  progress(q) {
    const m = MOVE.get(q.move), st = (this.S.moves[m.id] = this.suggest(m)), time = m.kind === "time", unit = time ? "seconds" : "reps", inc = time ? 5 : 1, [lo, hi, step] = this.range(m), all = (f) => q.sets.every(f);
    st.weight = q.weight; st.target = q.target; st.rung = q.rung ?? st.rung; st.lastWeek = this.S.week; st.times++;
    if (all((x) => x.result === "done")) {
      st.failStreak = 0;
      if (st.target < m.hi) { st.target += inc; return `Next time: 3 x ${st.target} ${unit}`; }
      if (loaded(m)) {
        if (st.weight + step <= hi) { st.weight += step; st.target = m.lo; return `Next time: ${fmt(st.weight)} ${this.u}, 3 x ${st.target}`; }
        st.target = Math.min(st.target + inc, 30); return `That is your heaviest weight. Next time: 3 x ${st.target}`;
      }
      if (st.rung + 1 < m.ladder.length) { st.rung++; st.target = m.lo; return `Next time: ${moveName(m, st.rung)}, 3 x ${st.target}`; }
      st.target = Math.min(st.target + inc, time ? 180 : 50); return `Next time: 3 x ${st.target} ${unit}`;
    }
    if (all((x) => x.result === "skip")) return "Skipped. Nothing changes.";
    if (all((x) => x.result !== "fail") || ++st.failStreak < 2) return `Same target next time: 3 x ${st.target} ${unit}`;
    st.failStreak = 0;
    if (loaded(m) && st.weight - step >= lo) { st.weight -= step; return `Backing off: ${fmt(st.weight)} ${this.u}, 3 x ${st.target}`; }
    if (st.target - inc >= m.lo) st.target = Math.max(m.lo, st.target - 2 * inc);
    else if (st.rung > 0) { st.rung--; st.target = m.lo; return `Backing off: ${moveName(m, st.rung)}, 3 x ${st.target}`; } else st.target = Math.max(time ? 10 : 3, st.target - 2 * inc);
    return `Backing off: 3 x ${st.target} ${unit}`;
  }

  // ---------- workout ----------
  ses() { return this.S.session ?? bad("No workout is in progress."); }
  start() {
    const S = this.S; if (S.session) bad("A workout is already in progress."); const d = DAYS[S.day];
    const ses = { id: S.nextSession++, day: S.day, week: S.week, started: new Date().toISOString(), lastSetAt: null, restFor: null, warmups: [], sets: [], quests: [], potion: null, bonusRolled: false, bossDown: false, damage: 0, gold: 0, xp: {}, kills: [], loot: [] };
    const add = (x, kind, name, lift, special) => { const [weight, capped] = this.barLoad(S.tm[lift] * x.pct); ses.sets.push({ kind, name, lift, pct: x.pct, weight, target: x.reps, plus: x.plus, special, capped, result: null, reps: null, damage: 0 }); };
    d.mainSets.forEach((x, i) => add(x, "main", LIFT_NAMES[d.main], d.main, isSpecial(d, i))); d.secondSets.forEach((x) => add(x, "second", d.second, d.secondLift, false));
    if (S.settings.warmups) ses.warmups = this.warmupsFor(d, ses.sets[0].weight);
    this.fillBoard(S.day); for (const b of S.board[S.day]) ses.quests.push(this.makeQuest(b.move)); S.session = ses;
    const boss = this.bossOf(S.day); S.bosses[boss.id] ??= this.spawnBoss(d, boss); S.mob ??= this.spawnMob(d);
  }
  /** The classic 5/3/1 ramp: 40, 50 and 60% of the training max, leaving out anything not lighter than the first work set. */
  warmupsFor(d, first) {
    const res = [], ramp = [[0.4, 5], [0.5, 5], [0.6, 3]]; if (d.mainSets[0].pct <= 0.7) ramp.pop();
    for (const [pct, reps] of ramp) { const [weight] = this.barLoad(this.S.tm[d.main] * pct); if (weight < first && (!res.length || weight > res.at(-1).weight)) res.push({ weight, reps, result: null }); }
    return res;
  }
  logWarmup(index, skip) {
    const ses = this.ses(), next = ses.warmups.findIndex((x) => x.result == null); if (next < 0 || next !== index) bad("That warm-up is already logged.");
    if (skip) { for (const x of ses.warmups) x.result ??= "skip"; return; }
    ses.warmups[next].result = "done"; ses.lastSetAt = new Date().toISOString(); ses.restFor = Math.min(60, this.S.settings.rest);
  }
  best(lift) { return get(this.S.bestE1Rm, lift, this.S.start1Rm[lift]); }
  checkRecord(set, reps) {
    const S = this.S, now = e1rm(set.weight, reps); if (reps < 1 || now <= this.best(set.lift) + 0.01) return;
    S.bestE1Rm[set.lift] = now; const n = (S.records[set.lift] = get(S.records, set.lift) + 1);
    this.ev("record", { text: `${LIFT_NAMES[set.lift]}: ${fmt(set.weight)} x ${reps}, about ${Math.round(now)} ${this.u}`, value: even(now), id: set.lift });
    for (const t of TROPHIES) if (t.lift === set.lift && n >= t.need && !Object.hasOwn(S.log, t.id)) { S.log[t.id] = 1; S.session?.loot.push(t.name); this.ev("loot", { text: t.name, id: t.id, rarity: "trophy" }); }
    this.gold(this.goldBase * 4); if (this.chance(0.5)) this.gearDrop(); else this.potionDrop(); this.sideRolls(1);
  }
  /** Log a set. quest is null for a main or secondary set. */
  logSet(quest, index, result, reps) {
    const S = this.S, ses = this.ses(), d = DAYS[ses.day]; let list = ses.sets, q = null;
    if (quest != null) { q = ses.quests[quest] ?? bad("That quest does not exist."); list = q.sets; }
    const next = list.findIndex((x) => x.result == null); if (next < 0 || next !== index) bad("That set is already logged."); const set = list[next];
    if (!["done", "fail", "skip"].includes(result)) bad("Unknown result."); let r = reps ?? (result === "done" ? set.target : 0);
    if (!Number.isInteger(r) || r < 0 || r > 600) bad("That rep count does not look right.");
    if (result === "done" && r < set.target) bad(`A completed set needs at least ${set.target}. Use Fail instead.`); if (result === "fail" && r >= set.target) bad(`${r} reps meets the target. Use Complete instead.`);
    if (result === "done" && !set.plus) r = set.target;
    this.ev("foe", { foe: { ...this.target() } }); const before = ses.damage, main = set.kind === "main";
    ses.lastSetAt = result === "skip" ? null : new Date().toISOString(); ses.restFor = null; if (!q) for (const x of ses.warmups) x.result ??= "skip";
    if (result === "done") {
      const top = q ? 1 : top2(d), def = q ? null : main ? d.mainSets[next] : d.secondSets[next - d.mainSets.length], mult = q ? QUEST_MULT : setMult(def, main, top, set.special), hits = set.special ? Math.min(r, 30) : 1;
      if (set.special) this.ev("special", { text: `Special attack: ${hits} hit${hits === 1 ? "" : "s"}` });
      // Damage is resolved before the set is marked, so the last main set still lands on the small monster.
      for (let i = 0; i < hits; i++) this.hit(this.roll(1, this.maxHit(q ? "slayer" : set.lift, mult)));
      if (q) this.giveXp("slayer", (weeklyXp(this.level("slayer")) / QUESTS_PER_WEEK) * 0.2);
      else this.giveXp(set.lift, (weeklyXp(this.level(set.lift)) * effort(def, main, top, set.plus ? Math.min(r, set.target === 1 ? 10 : set.target * 2) : r)) / WEEK_EFFORT[set.lift]);
    } else if (result === "fail") this.ev("miss", { id: this.target().id });
    set.result = result; set.reps = result === "skip" ? null : r; set.damage = ses.damage - before;
    if (main) { const w = S.weekLifts[set.lift]; if (set.target === 1 && set.plus) { if (result !== "skip") w.amrap = r; if (result === "done") this.checkRecord(set, r); } else if (result === "fail") w.fails++; }
    if (q && finished(q)) this.finishQuest(q);
    if (main && ses.sets.every((x) => x.kind !== "main" || x.result != null) && !ses.bossDown) this.ev("foe", { text: "boss", foe: { ...this.target() } });
    return set;
  }
  finishQuest(q) {
    const ses = this.ses(); q.next = this.progress(q); if (q.sets.every((x) => x.result === "skip")) return;
    const clean = q.sets.every((x) => x.result === "done"); this.ev("quest", { text: q.name, value: clean ? 1 : 0, id: q.next });
    this.giveXp("slayer", (weeklyXp(this.level("slayer")) / QUESTS_PER_WEEK) * (clean ? 0.4 : 0.2)); this.gold(this.goldBase * (clean ? 0.8 : 0.4));
    if (!ses.bonusRolled && ses.quests.every((x) => finished(x) && x.sets.some((y) => y.result !== "skip"))) { ses.bonusRolled = true; this.ev("bonus", { text: "All three quests done: bonus loot" }); this.gold(this.goldBase * 1.5); this.sideRolls(2); }
  }
  /** What a quest can be swapped for: same slot, not already on today's board. Moves no other day is using come first, then the longest unused. */
  swapOptions(quest) {
    const ses = this.ses(), q = ses.quests[quest]; if (!q || started(q)) return []; const today = new Set(ses.quests.map((x) => x.move));
    return this.pool(ses.day, quest).filter((m) => !today.has(m.id)).sort((a, b) => this.daysUsing(a.id, ses.day).length - this.daysUsing(b.id, ses.day).length || this.lastWeekOf(a.id) - this.lastWeekOf(b.id)).map((m) => m.id);
  }
  daysUsing(move, except) { return DAYS.filter((_, i) => i !== except && (this.S.board[i] ?? []).some((b) => b.move === move)).map((d) => d.name); }
  openQuest(quest, msg) { const q = this.ses().quests[quest] ?? bad("That quest does not exist."); if (started(q)) bad(msg); return q; }
  rerollPick(quest) { const q = this.openQuest(quest, "You have already started that quest."); return this.pick(this.ses().day, quest, q.move); }
  reroll(quest, move) {
    const ses = this.ses(); this.openQuest(quest, "You have already started that quest."); if (this.pool(ses.day, quest).every((m) => m.id !== move)) bad("That movement does not fit this quest.");
    if (ses.quests.some((q, i) => i !== quest && q.move === move)) bad("That movement is already on today's board."); ses.quests[quest] = this.makeQuest(move); this.S.board[ses.day][quest] = { move, since: ses.week };
  }
  questWeight(quest, weight) {
    const q = this.openQuest(quest, "The weight is fixed once the quest has started."); if (!loaded(q) || !Number.isFinite(weight)) bad("That quest has no weight to change.");
    q.weight = this.snap(MOVE.get(q.move), weight); q.first = false; for (const x of q.sets) x.weight = q.weight;
  }
  /** Pick the variation, and on a first visit the reps, for a bodyweight or timed quest. */
  questTune(quest, rung, target) {
    const q = this.openQuest(quest, "The quest has already started."), m = MOVE.get(q.move); if (!m.ladder) bad("That quest has no variations.");
    q.rung = clamp(rung, 0, m.ladder.length - 1); if (q.first) q.target = clamp(target, m.lo, m.hi); q.name = moveName(m, q.rung); for (const x of q.sets) { x.name = q.name; x.target = q.target; }
  }
  /** End the workout. Anything not logged counts as skipped. */
  finish() {
    const S = this.S, ses = this.ses(); if (!ses.sets.some(ran) && !ses.quests.some((q) => q.sets.some(ran))) { S.session = null; return ses; }   // nothing was done: stay on the same day
    for (const x of ses.sets) x.result ??= "skip";
    // A quest left partway keeps its saved target; remember the confirmed weight.
    for (const q of ses.quests) if (started(q) && !finished(q)) { const st = (S.moves[q.move] = this.suggest(MOVE.get(q.move))); st.weight = q.weight; st.target = q.target; st.rung = q.rung ?? st.rung; st.lastWeek = S.week; }
    S.lastWorkoutAt = ses.lastSetAt ?? ses.started;   // when you last trained, not when you pressed Finish
    S.session = null; S.workouts++; this.advance(); return ses;
  }

  // ---------- coming back after a break ----------
  /** Days since the last workout if that is long enough to ask about, otherwise 0. */
  breakDays(now = Date.now()) { const S = this.S; if (S.session || !S.lastWorkoutAt || S.breakAnswered === S.lastWorkoutAt) return 0; const days = Math.trunc((now - Date.parse(S.lastWorkoutAt)) / 864e5); return days >= BREAK_DAYS ? days : 0; }
  lowered(lift) { const c = this.S.settings; return Math.max(c.bar, Math.floor(r6((this.S.tm[lift] * 0.9) / c.step)) * c.step); }
  answerBreak(lower, now = Date.now()) {
    const S = this.S, days = this.breakDays(now); if (!days) bad("That question has already been answered."); S.breakAnswered = S.lastWorkoutAt; if (!lower) return [];
    return LIFTS.map((l) => { const c = { lift: l, old: S.tm[l], new: this.lowered(l), reason: `Back after ${days} days: lowered 10%` }; S.tm[l] = c.new; S.stall[l] = 0; return c; });
  }
  skipDay() { if (this.S.session) bad("Finish the current workout first."); this.advance(); }
  advance() {
    const S = this.S; if (++S.day < DAYS.length) return; S.lastWeek = this.endWeek(); S.lastWeekNo = S.week; S.day = 0; S.week++; DAYS.forEach((_, d) => this.fillBoard(d)); this.ev("week", { text: `Week ${S.lastWeekNo} complete` });
  }
  /** nSuns progression on the 1+ set, plus a graded back-off. */
  endWeek() {
    const S = this.S, c = S.settings, st = c.step, inc = this.unit.inc;
    return LIFTS.map((l) => {
      const w = S.weekLifts[l], old = S.tm[l], lower = l === "squat" || l === "deadlift", down = (f) => Math.max(c.bar, Math.min(old - st, Math.floor(r6((old * f) / st)) * st)); let tm = old, why;
      if (w.amrap === 0 || w.fails >= 2) { tm = down(0.95); S.stall[l] = 0; why = w.amrap === 0 ? "Missed the 1+ set: backed off 5%" : `${w.fails} failed sets: backed off 5%`; }
      else if (w.amrap == null) why = "1+ set not done: no change";
      else if (w.fails === 1 || w.amrap === 1) { why = w.fails === 1 ? "One failed set: held" : "1 rep on the 1+ set: held"; if (++S.stall[l] >= 2) { tm = down(0.9); S.stall[l] = 0; why = "Two weeks without an increase: reset 10%"; } }
      else {
        const up = inc * increase(w.amrap, lower); tm = Math.max(old, Math.min(this.tmCap, old + up)); S.stall[l] = 0;
        why = tm - old < up ? `${w.amrap} reps on the 1+ set, but you are at your ${fmt(c.maxLoad)} ${this.u} plate limit` : `${w.amrap} reps on the 1+ set: +${fmt(up)} ${this.u}`;
      }
      S.tm[l] = tm; S.weekLifts[l] = { fails: 0, amrap: null }; return { lift: l, old, new: tm, reason: why };
    });
  }

  // ---------- shop, gear, potions ----------
  get potionPrice() { return 120 + 6 * this.combat; }
  pay(n) { if (this.S.gold < n) bad("Not enough gold."); this.S.gold -= n; }
  buy(id) {
    const S = this.S, p = id.startsWith("potion_") && POTION.get(id.slice(7)); if (p) { this.pay(this.potionPrice); S.potions[p.id] = get(S.potions, p.id) + 1; return; }
    const it = ITEM.get(id); if (it?.source !== "shop") bad("The shop does not sell that."); if (S.owned.includes(id)) bad("You already own that."); if (this.combat < it.req) bad(`You need combat level ${it.req}.`);
    this.pay(it.price); S.owned.push(id); S.log[id] = get(S.log, id) + 1;
  }
  equip(id) { const it = ITEM.get(id); if (!it || !this.S.owned.includes(id)) bad("You do not own that."); if (this.combat < it.req) bad(`You need combat level ${it.req}.`); this.S.equipped[it.slot] = id; }
  unequip(slot) { delete this.S.equipped[slot]; }
  setPet(id) { if (!id) { this.S.pet = null; return; } if (!PET.has(id) || !Object.hasOwn(this.S.log, id)) bad("You do not have that pet."); this.S.pet = id; }
  drink(id) { const ses = this.ses(); if (ses.potion) bad("One potion per workout."); if (get(this.S.potions, id) < 1) bad("You do not have that potion."); this.S.potions[id]--; ses.potion = id; }

  // ---------- settings ----------
  setTm(lift, tm) {
    const S = this.S, c = S.settings; if (!LIFTS.includes(lift) || !Number.isFinite(tm)) bad("Unknown lift."); if (tm < c.bar || tm > this.tmCap) bad(`Training max must be between ${fmt(c.bar)} and ${fmt(this.tmCap)} ${this.u}.`);
    S.tm[lift] = away(tm / c.step) * c.step; S.stall[lift] = 0;
  }
  setSettings(n) {
    const L = this.unit.lim, within = (v, [lo, hi]) => Number.isFinite(v) && v >= lo && v <= hi;
    if (!(within(n.bar, L.bar) && within(n.step, L.step) && within(n.maxLoad, [n.bar + L.room, L.load]) && within(n.dbMin, L.dbMin) && within(n.dbStep, L.dbStep) && within(n.dbMax, [n.dbMin, L.db]) && within(n.rest, [10, 900]))) bad("One of those settings is out of range.");
    const { bar, step, maxLoad, dbMin, dbMax, dbStep, rest } = n; this.S.settings = { bar, step, maxLoad, dbMin, dbMax, dbStep, bench: !!n.bench, pullBar: !!n.pullBar, warmups: !!n.warmups, rest: Math.round(rest), autoRest: !!n.autoRest, sound: !!n.sound, unit: this.u };
  }
  /** Switch between pounds and kilograms. Weights move to the nearest one the equipment can make. */
  setUnit(unit) {
    const S = this.S, c = S.settings; if (!Object.hasOwn(UNITS, unit)) bad("Unknown unit."); if (S.session) bad("Finish the current workout first."); if (unit === this.u) return;
    const kg = unit === "kg", f = kg ? KG : 1 / KG, cv = (v) => r6(v * f), to = (v, st) => Math.max(st, away((v * f) / st) * st), swap = (v, pairs, st) => { const p = pairs.find((x) => x[kg ? 0 : 1] === v); return p ? p[kg ? 1 : 0] : to(v, st); };
    const L = UNITS[unit].lim, bar = clamp(swap(c.bar, [[45, 20], [35, 15]], kg ? 0.5 : 1), ...L.bar), step = clamp(swap(c.step, [[5, 2.5], [2.5, 1.25], [10, 5]], kg ? 0.5 : 1), ...L.step), dbStep = clamp(swap(c.dbStep, [[5, 2.5], [2.5, 1.25], [10, 5]], kg ? 0.5 : 1), ...L.dbStep), dbMin = clamp(swap(c.dbMin, [[5, 2.5], [10, 5]], kg ? 0.5 : 1), ...L.dbMin);
    const fit = (v, lo, st, hi) => clamp(lo + Math.floor(r6((v * f - lo) / st)) * st, lo, hi);
    S.settings = { ...c, unit, bar, step, dbStep, dbMin, dbMax: fit(c.dbMax, dbMin, dbStep, L.db), maxLoad: Math.max(bar + L.room, fit(c.maxLoad, bar, step, L.load)) };
    for (const l of LIFTS) { S.start1Rm[l] = cv(S.start1Rm[l]); if (Object.hasOwn(S.bestE1Rm, l)) S.bestE1Rm[l] = cv(S.bestE1Rm[l]); S.tm[l] = clamp(away((S.tm[l] * f) / step) * step, bar, this.tmCap); }
    for (const [id, m] of Object.entries(S.moves)) if (loaded(MOVE.get(id))) m.weight = this.snap(MOVE.get(id), m.weight * f);
    S.lastWeek = null;   // its reasons are written in the old unit; the history keeps them
  }
}
/** How many basic increases a 1+ set earns. */
export const increase = (reps, lower) => (reps <= 3 ? 1 : reps <= 5 ? (lower ? 2 : 1) : lower ? 3 : 2);

/** Everything the screens need, worked out from the save. */
export function view(s, undo) {
  const e = new Engine(s), ses = s.session, per = (f) => Object.fromEntries(LIFTS.map((l) => [l, f(l)])), { name, tm, start1Rm, stall, weekLifts, gold, week, day, workouts, bosses, owned, equipped, potions, log, kills, pet, board, moves, settings, lastWeek, lastWeekNo, records, lastWorkoutAt } = s;
  return {
    created: true, now: new Date().toISOString(), name, tm, start1Rm, stall, weekLifts, gold, week, day, workouts, bosses, owned, equipped, potions, log, kills, pet, board, moves, settings, lastWeek, lastWeekNo, records, lastWorkoutAt, undo,
    session: ses,
    swaps: ses && ses.quests.map((_, i) => e.swapOptions(i).map((m) => { const q = e.makeQuest(m); return { move: q.move, name: q.name, kind: q.kind, weight: q.weight, target: q.target, first: q.first, also: e.daysUsing(m, ses.day) }; })),
    foe: ses && e.target(), best: per((l) => e.best(l)), breakDays: e.breakDays(), lowered: per((l) => e.lowered(l)), tmCap: e.tmCap, potionPrice: e.potionPrice, combat: e.combat, totalLevel: sum(Object.keys(s.xp).map((k) => e.level(k))), gear: e.gear(),
    skills: [...LIFTS, "slayer", "hitpoints"].map((k) => { const xp = get(s.xp, k), level = levelOf(xp); return { id: k, name: LIFT_NAMES[k], level, xp, from: xpFor(level), to: xpFor(Math.min(99, level + 1)), maxHit: k === "hitpoints" ? 0 : e.maxHit(k) }; }),
    plan: DAYS.map((d, i) => { const b = e.bossOf(i), top = Math.max(...d.mainSets.map((x) => x.pct)) * tm[d.main]; return { name: d.name, second: d.second, bossId: b.id, bossName: bosses[b.id]?.name ?? b.name, top, load: e.barLoad(top)[0], quests: (board[i] ?? []).map((q) => q.move) }; }),
  };
}
