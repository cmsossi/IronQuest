// Reads a backup file. Everything is checked and rebuilt field by field, so a damaged or tampered file is refused whole.
// Files from the home server version have the same layout, so they work too.
import { LIFTS, LIFT_NAMES, DAYS, SLOTS, ITEM, MOVE, MOB, BOSS, PET, POTION, TROPHY } from "./content.js";
import { Engine, GameError, UNITS, upgrade } from "./engine.js";

const no = () => { throw new GameError("That file is damaged, or isn't an IronQuest backup. Nothing was changed."); };
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const num = (lo = 0, hi = 1e6) => (v) => (typeof v === "number" && v >= lo && v <= hi ? v : no());
const int = (lo = 0, hi = 1e12) => (v) => (Number.isInteger(v) && v >= lo && v <= hi ? v : no());
const str = (max = 200) => (v) => (typeof v === "string" && v.length <= max ? v : no());
const bool = (v) => (typeof v === "boolean" ? v : no());
const one = (...l) => (v) => (l.includes(v) ? v : no());
const date = (v) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : no());
const opt = (f, d = () => null) => (v) => (v == null ? d() : f(v));
const list = (f, lo = 0, hi = 1e6) => (v) => (Array.isArray(v) && v.length >= lo && v.length <= hi ? v.map((x) => f(x)) : no());
const dict = (k, f) => (v) => (isObj(v) ? Object.fromEntries(Object.entries(v).map(([a, b]) => [k(a), f(b)])) : no());
const full = (keys, f) => (v) => (isObj(v) ? Object.fromEntries(keys.map((k) => [k, f(v[k])])) : no());
const shape = (o) => (v) => (isObj(v) ? Object.fromEntries(Object.entries(o).map(([k, f]) => [k, f(v[k])])) : no());
const none = () => ({}), yes = () => true;

const lift = one(...LIFTS), skill = one(...Object.keys(LIFT_NAMES)), move = one(...MOVE.keys()), boss = one(...BOSS.keys()), item = one(...ITEM.keys()), potion = one(...POTION.keys()), day = one("0", "1", "2", "3", "4"), unit = one(...Object.keys(UNITS));
const found = one(...ITEM.keys(), ...PET.keys(), ...TROPHY.keys(), ...[...POTION.keys()].map((p) => "potion_" + p)), foeId = one(...MOB.keys(), ...BOSS.keys());
const dayNo = int(0, 4), result = opt(one("done", "fail", "skip")), kg = num(0, 5000), tmRow = { lift, old: kg, new: kg, reason: str() };
const foe = (v) => { const f = shape({ id: foeId, name: str(60), boss: bool, level: int(1, 1000), hp: int(1, 1e6), maxHp: int(1, 1e6) })(v); return f.hp <= f.maxHp && f.boss === BOSS.has(f.id) ? f : no(); };
const set = shape({ kind: one("main", "second", "quest"), name: str(60), lift: skill, pct: num(0, 1), weight: kg, target: int(1, 600), plus: bool, special: bool, capped: bool, result, reps: opt(int(0, 600)), damage: int(0, 1e6) });
const rung = (id, v) => v >= 0 && v < (MOVE.get(id).ladder?.length ?? 1);
const quest = (v) => { const q = shape({ move, name: str(60), kind: one("db", "bar", "body", "time"), weight: kg, target: int(1, 600), rung: opt(int(0, 20)), first: bool, next: opt(str()), sets: list(set, 3, 3) })(v); return q.kind === MOVE.get(q.move).kind && (q.rung == null) === !MOVE.get(q.move).ladder && rung(q.move, q.rung ?? 0) ? q : no(); };
const session = (v) => {
  const s = shape({ id: int(1), day: dayNo, week: int(1, 1e5), started: date, lastSetAt: opt(date), restFor: opt(int(0, 900)), warmups: opt(list(shape({ weight: kg, reps: int(1, 100), result }), 0, 3), () => []), sets: list(set), quests: list(quest, 3, 3),
    potion: opt(potion), bonusRolled: bool, bossDown: bool, damage: int(), gold: int(), xp: dict(skill, int()), kills: list(str(60), 0, 999), loot: list(str(80), 0, 999) })(v);
  const d = DAYS[s.day]; return s.sets.length === d.mainSets.length + d.secondSets.length ? s : no();
};
const state = shape({
  version: opt(int(0, 2), () => 0), name: str(20), start1Rm: full(LIFTS, kg), tm: full(LIFTS, kg), stall: full(LIFTS, int(0, 9)), weekLifts: full(LIFTS, shape({ fails: int(0, 99), amrap: opt(int(0, 600)) })), xp: full(Object.keys(LIFT_NAMES), int(0, 2e8)),
  gold: int(), week: int(1, 1e5), day: dayNo, nextSession: int(1), workouts: int(), session: opt(session), mob: opt(foe), bosses: opt(dict(boss, foe), none), dayBoss: opt(dict(day, boss), none), owned: list(item), equipped: dict(one(...SLOTS), item), potions: dict(potion, int()),
  log: dict(found, int()), kills: dict(foeId, int()), pet: opt(one(...PET.keys())), board: full(["0", "1", "2", "3", "4"], list(shape({ move, since: int(0, 1e5) }), 3, 3)),
  moves: dict(move, shape({ weight: kg, target: int(1, 600), rung: int(0, 20), failStreak: int(0, 9), lastWeek: int(0, 1e5), times: int() })),
  settings: shape({ bar: num(), step: num(), maxLoad: num(), dbMin: num(), dbMax: num(), dbStep: num(), bench: bool, pullBar: opt(bool, yes), warmups: opt(bool, yes), rest: num(), autoRest: bool, sound: bool, unit: opt(unit, () => "lb") }),
  bestE1Rm: opt(dict(lift, kg), none), records: opt(dict(lift, int()), none), lastWorkoutAt: opt(date), breakAnswered: opt(date), lastWeek: opt(list(shape(tmRow), 0, 4)), lastWeekNo: int(0, 1e5),
  rng: (v) => (typeof v === "string" && /^\d{1,20}$/.test(v) && BigInt(v) > 0n && BigInt(v) < 1n << 64n ? v : no()),
});
const lb = opt(unit, () => "lb");
const file = shape({
  app: one("IronQuest"), save: list(shape({ state, updated: date }), 1, 1),
  sets: list(shape({ id: int(1), ts: date, session: int(1), week: int(1, 1e5), day: dayNo, kind: one("main", "second", "quest"), move: str(60), name: str(60), lift: skill, weight: kg, target: int(1, 600), reps: opt(int(0, 600)), result: one("done", "fail", "skip"), special: one(0, 1), damage: int(), unit: lb })),
  trainingMaxes: list(shape({ id: int(1), ts: date, week: int(1, 1e5), ...tmRow, unit: lb })),
  workouts: list(shape({ id: int(1), started: date, ended: date, week: int(1, 1e5), day: dayNo, summary: shape({ damage: int(), gold: int(), xp: dict(skill, int()), kills: list(str(60)), loot: list(str(80)), done: int(), failed: int(), total: int(), quests: int() }) })),
});

/** Text of a backup file in, checked data out. Throws a GameError if anything is wrong. */
export function parseBackup(text) {
  let raw; try { raw = JSON.parse(text.replace(/^\uFEFF/, "").replace(/("rng"\s*:\s*)(\d+)/g, '$1"$2"')); } catch { no(); }   // rng is a 64-bit number, too big for a JavaScript one
  const f = file(raw), s = f.save[0].state;
  if (Object.entries(s.equipped).some(([slot, id]) => ITEM.get(id).slot !== slot || !s.owned.includes(id)) || new Set(s.owned).size !== s.owned.length || Object.entries(s.moves).some(([id, m]) => !rung(id, m.rung))) no();
  if (Object.entries(s.bosses).some(([id, b]) => b.id !== id) || (s.mob && !MOB.has(s.mob.id)) || Object.entries(s.dayBoss).some(([d, b]) => DAYS[d].bosses.every((x) => x.id !== b))) no();
  try { new Engine(s).setSettings(s.settings); } catch { no(); }
  upgrade(s); return f;
}
