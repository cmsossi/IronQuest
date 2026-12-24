import { mobUrl, bossUrl, itemUrl, potionUrl, goldUrl, skillUrl, trophyUrl } from "./sprites.js";
import { LIFT_NAMES, SLOTS, DAYS, MOVES, MOBS, ITEMS, POTIONS, PETS, TROPHIES } from "./content.js";
import { GameError, UNITS, defaults, increase } from "./engine.js";
import { get, post as send } from "./store.js";
import { parseBackup } from "./backup.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const n0 = (v) => Math.round(v).toLocaleString("en-US");
const lb = (v) => String(+(+v).toFixed(2)), unit = () => S.settings.unit, wt = (v) => `${lb(v)} ${unit()}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const signed = (v) => (v > 0 ? "+" : "") + lb(v);

const C = { items: ITEMS, slots: SLOTS, mobs: MOBS, lifts: LIFT_NAMES, moves: MOVES, trophies: TROPHIES, potions: POTIONS, pets: PETS, days: DAYS };
let S = null, H = null;
let tab = "fight", focus = "main", failing = false, reps = null, slot = "weapon", gearTab = "gear", moreTab = "records", busy = false;
let playId = 0, newUnit = /^en-(US|LR)|^my/.test(navigator.language) ? "lb" : "kg", draft = {};
const chat = JSON.parse(sessionStorage.getItem("iq-chat") || "[]");
const byId = (list, id) => list.find((x) => x.id === id);

// ---------- saving ----------
async function post(name, body) {
  if (busy) return null;
  busy = true;
  try { const j = await send(name, body); S = j.state; H = null; return j; }
  catch (e) {
    if (!(e instanceof GameError)) console.error(e);
    toast(e instanceof GameError ? e.message : e.name === "QuotaExceededError" ? "This device is out of storage space, so that wasn't saved." : "Your browser couldn't save that. Check the screen, then try again.");
    if (S?.created) try { S = await get("state"); render(); } catch { /* the message above already says it */ }
    return null;
  } finally { busy = false; }
}
let toastT;
function toast(t) { $("#toast").textContent = t; clearTimeout(toastT); toastT = setTimeout(() => ($("#toast").textContent = ""), 5000); }
function say(html) {
  chat.push(html); if (chat.length > 60) chat.shift();
  sessionStorage.setItem("iq-chat", JSON.stringify(chat));
  const c = $("#chat"); if (c) { c.insertAdjacentHTML("beforeend", `<div>${html}</div>`); c.scrollTop = c.scrollHeight; }
}

// ---------- helpers ----------
const ses = () => S.session;
const mainNow = () => ses().sets.findIndex((x) => !x.result);
const questNow = (q) => q.sets.findIndex((x) => !x.result);
const bossDef = (id) => C.days.flatMap((d) => d.bosses).find((b) => b.id === id);
const foeUrl = (id) => bossDef(id) ? bossUrl(id) : mobUrl(byId(C.mobs, id));
const petUrl = (id) => { const p = byId(C.pets, id); return p.source === "any" ? mobUrl(byId(C.mobs, "cockerel")) : bossUrl(p.source); };
const moveOf = (id) => byId(C.moves, id);
const skill = (id) => byId(S.skills, id);
function plates(w) {
  let side = (w - S.settings.bar) / 2; const out = [];
  if (side <= 0) return "Empty bar";
  for (const p of UNITS[unit()].plates) while (side >= p - 1e-6) { out.push(p); side -= p; }
  return "Each side: " + out.map(lb).join(" + ");
}
const unitOf = (q) => (q.kind === "time" ? " sec" : " reps");
const questLoad = (q) => (q.kind === "db" ? `${wt(q.weight)}` : q.kind === "bar" ? `${wt(q.weight)} bar` : "Bodyweight");
const bonus = (i) => [i.str && `+${i.str} strength`, i.xp && `+${i.xp}% XP`, i.luck && `+${i.luck}% drops`].filter(Boolean).join(", ");
function amrapHint(lift, r) {
  const big = lift === "squat" || lift === "deadlift", w = S.weekLifts[lift];
  if (r === 1) return "1 rep: your training max holds next week.";
  if (w.fails >= 2) return `You have ${w.fails} failed sets this week, so this lift backs off 5%.`;
  if (w.fails === 1) return "One failed set this week, so the weight holds next week.";
  const up = UNITS[unit()].inc * increase(r, big);
  return `${r} reps: +${lb(up)} ${unit()} on your training max next week.`;
}

/** Fewest reps on this 1+ set that beat the best estimated max. Same formula as the rules. */
function recordHint(x) {
  const best = S.best[x.lift];
  for (let r = 1; r <= 10; r++) if (est(x.weight, r) > best + 0.01) return `${plural(r, "rep")} or more beats your best (about ${n0(best)} ${unit()}).`;
  return "";
}
const warmNow = () => (ses().sets.some((x) => x.result) ? -1 : (ses().warmups || []).findIndex((x) => !x.result));

// ---------- rest timer ----------
const Rest = {
  key: () => (ses()?.lastSetAt ? ses().id + "|" + ses().lastSetAt : null),
  mem: JSON.parse(localStorage.getItem("iq-rest") || "{}"), beeped: null,
  store() { localStorage.setItem("iq-rest", JSON.stringify(this.mem)); },
  adj() { return this.mem.key === this.key() ? this.mem : { key: this.key(), add: 0, off: false }; },
  left() {
    if (!S?.settings.autoRest || !this.key()) return null;
    const a = this.adj(); if (a.off) return null;
    const left = Date.parse(ses().lastSetAt) / 1000 + (ses().restFor ?? S.settings.rest) + a.add - Date.now() / 1000;
    return left < -900 ? null : left;
  },
  bump(s) { const a = this.adj(), l = this.left() ?? 0; this.mem = { ...a, add: a.add + (l < 0 ? -l : 0) + s }; if (this.left() > 0) this.beeped = null; this.store(); this.tick(); },
  stop() { this.mem = { ...this.adj(), off: true }; this.store(); this.tick(); },
  tick() {
    const el = $("#rest"); if (!el) return;
    const l = this.left(), any = ses() && (mainNow() >= 0 || ses().quests.some((q) => questNow(q) >= 0));
    el.hidden = l === null || !any; if (el.hidden) return;
    const over = l <= 0, s = Math.ceil(l);
    el.classList.toggle("over", over);
    $(".time", el).textContent = over ? "Rest over!" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    $("[data-act=rest-stop]", el).textContent = over ? "OK" : "Skip"; $("[data-v='-15']", el).hidden = over;
    if (over && this.beeped !== this.key()) { const fresh = l > -3; this.beeped = this.key(); if (fresh) alarm(); }
  },
};
setInterval(() => Rest.tick(), 250);
let ac = null;
addEventListener("pointerdown", () => { try { ac ??= new AudioContext(); if (ac.state === "suspended") ac.resume(); } catch { /* no audio */ } });
function tone(freq, at, len, type = "square", vol = 0.08) {
  if (!ac || !S?.settings.sound) return;
  const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + at;
  o.type = type; o.frequency.value = freq; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + len);
  o.connect(g).connect(ac.destination); o.start(t); o.stop(t + len);
}
function alarm() { [0, 0.22, 0.44].forEach((t, i) => tone([660, 660, 990][i], t, 0.2, "square", 0.14)); navigator.vibrate?.([200, 100, 200]); }
const sfx = { hit: () => tone(150, 0, 0.09), miss: () => tone(90, 0, 0.2, "sine", 0.15), kill: () => [330, 262, 196].forEach((f, i) => tone(f, i * 0.07, 0.1)),
  level: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.11, 0.22)), loot: () => [880, 1175, 1568].forEach((f, i) => tone(f, i * 0.09, 0.2, "triangle", 0.14)) };

let lock = null;
async function keepAwake() {
  try {
    if (ses() && document.visibilityState === "visible") { if (!lock || lock.released) lock = await navigator.wakeLock?.request("screen"); }
    else if (lock) { await lock.release(); lock = null; }
  } catch { /* not allowed right now */ }
}
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible") return;
  keepAwake(); Rest.tick();
  if (S?.created && !busy && tab === "fight") try { const st = await get("state"); if (JSON.stringify(st.session) !== JSON.stringify(S.session) || st.workouts !== S.workouts) { S = st; focus = "main"; failing = false; render(); } } catch { /* try again next time */ }
});

// ---------- arena ----------
const arena = document.createElement("div"); arena.id = "arena";
function drawFoe(f, day) {
  if (!f) return;
  arena.dataset.day = day ?? arena.dataset.day;
  arena.innerHTML = `<div class="shade"></div><div class="foe ${f.boss ? "boss" : ""}"><img alt="" src="${foeUrl(f.id)}"></div>
    ${S.pet ? `<img class="pet" alt="" src="${petUrl(S.pet)}">` : ""}
    <div class="tag"><div class="row between"><span>${f.boss ? "BOSS: " : ""}${esc(f.name)}</span><span class="hpn"></span></div><div class="hp"><i></i></div></div>`;
  setHp(f.hp, f.maxHp);
}
function setHp(hp, max) { const n = $(".hpn", arena); if (!n) return; n.textContent = `${hp}/${max}`; $(".hp i", arena).style.width = (100 * hp) / max + "%"; }
function splat(v) {
  const e = document.createElement("div"); e.className = "splat" + (v ? "" : " zero"); e.textContent = v;
  e.style.left = `calc(50% + ${Math.random() * 90 - 68}px)`; e.style.top = 74 + Math.random() * 60 + "px";
  arena.append(e); setTimeout(() => e.remove(), 1100);
  const f = $(".foe", arena); if (v && f && !f.classList.contains("dead")) { f.classList.remove("hurt"); void f.offsetWidth; f.classList.add("hurt"); }
}
let bannerT;
function banner(html, ms = 2400) { const b = $("#banner"); b.innerHTML = `<div class="box" style="animation-duration:${ms}ms">${html}</div>`; clearTimeout(bannerT); bannerT = setTimeout(() => (b.innerHTML = ""), ms); }

async function play(events) {
  const id = ++playId, day = ses()?.day;
  let xpN = 0;
  // Text first, so nothing is lost if the next set is logged before the animation ends.
  for (const e of events) {
    if (e.type === "kill") say(`You defeated <b>${esc(e.text)}</b>.`);
    if (e.type === "gold") say(`You receive ${esc(e.text)}.`);
    if (e.type === "loot") say(`<span class="${e.rarity === "gear" || e.rarity === "potion" ? "" : e.rarity}">${e.rarity === "pet" ? "You have a funny feeling someone is following you: " : "Drop: "}${esc(e.text)}</span>`);
    if (e.type === "level") say(`<span class="lvl">Your ${esc(e.text)} level is now ${e.value}.</span>`);
    if (e.type === "quest") say(`Quest ${e.value ? "complete" : "finished"}: ${esc(e.text)}. ${esc(e.id)}`);
    if (e.type === "bonus") say(`<span class="lvl">${esc(e.text)}</span>`);
    if (e.type === "special") say(esc(e.text));
    if (e.type === "miss") say("You miss.");
    if (e.type === "record") say(`<span class="lvl">New record! ${esc(e.text)}.</span>`);
  }
  const hits = events.filter((e) => e.type === "hit").length;
  for (const e of events) {
    if (id !== playId) return;
    switch (e.type) {
      case "foe": drawFoe(e.foe, day); break;
      case "special": banner(`<h2>Special attack!</h2>`, 800); await wait(800); break;
      case "hit": splat(e.value); setHp(e.hp, e.maxHp); sfx.hit(); await wait(hits > 3 ? 260 : 450); break;
      case "miss": splat(0); sfx.miss(); await wait(450); break;
      case "kill": $(".foe", arena)?.classList.add("dead"); sfx.kill(); await wait(520); break;
      case "xp": {
        const d = document.createElement("div"); d.className = "drop"; d.style.animationDelay = xpN++ * 0.4 + "s";
        d.innerHTML = `<img alt="" src="${skillUrl(e.id)}">+${n0(e.value)}`; arena.append(d); setTimeout(() => d.remove(), 1800 + xpN * 400); break;
      }
      case "level": sfx.level(); banner(`<img alt="" src="${skillUrl(e.id)}"><h2>${esc(e.text)} ${e.value}</h2><span>Level up!</span>`); await wait(1000); break;
      case "record": sfx.level(); banner(`<img alt="" src="${trophyUrl(2)}"><h2>New record!</h2><span>${esc(e.text)}</span>`, 2600); await wait(2200); break;
      case "loot":
        if (["rare", "epic", "unique", "pet", "trophy"].includes(e.rarity)) { sfx.loot(); banner(`${lootImg(e.id)}<h2>${esc(e.text)}</h2><span class="${e.rarity}">${{ rare: "Rare drop", epic: "Very rare drop", unique: "Boss unique", pet: "Pet", trophy: "Trophy earned" }[e.rarity]}</span>`); await wait(1500); }
        break;
      case "bonus": sfx.loot(); await wait(200); break;
    }
  }
  if (id === playId && ses()) { await wait(250); if (id === playId && S.foe && ses()) { const h = $(".hpn", arena)?.textContent; if (h !== `${S.foe.hp}/${S.foe.maxHp}`) drawFoe(S.foe, day); } }
}
function lootImg(id) {
  if (id.startsWith("potion_")) return `<img alt="" src="${potionUrl(id.slice(7))}">`;
  if (id.startsWith("trophy_")) return `<img alt="" src="${trophyUrl(byId(C.trophies, id).tier)}">`;
  if (id.startsWith("pet_")) return `<img alt="" src="${petUrl(id)}">`;
  return `<img alt="" src="${itemUrl(byId(C.items, id))}">`;
}

// ---------- views ----------
function render() {
  document.body.classList.toggle("new", !S.created);
  document.body.dataset.tab = S.created ? tab : "fight";
  if (!S.created) { $("#top").innerHTML = `<span class="logo">IronQuest</span>`; $("#nav").innerHTML = $("#panel").innerHTML = ""; $("#fight").innerHTML = createView(); return; }
  $("#top").innerHTML = `<span class="logo grow">${esc(S.name)}</span><span title="Combat level"><img alt="Combat level" src="${itemUrl(byId(C.items, "steel_weapon"))}">${S.combat}</span><span title="Gold"><img alt="Gold" src="${goldUrl()}">${n0(S.gold)}</span>`;
  const icons = { fight: skillUrl("slayer"), skills: skillUrl("squat"), gear: itemUrl(byId(C.items, "steel_body")), log: itemUrl(byId(C.items, "ring_fortune")), more: skillUrl("deadlift") };
  $("#nav").innerHTML = Object.entries({ fight: "Fight", skills: "Skills", gear: "Gear", log: "Log", more: "More" })
    .map(([k, v]) => `<button data-act="tab" data-id="${k}" ${k === tab || (k === "skills" && tab === "fight" && innerWidth >= 1000) ? 'aria-current="page"' : ""}><img alt="" src="${icons[k]}">${v}</button>`).join("");
  renderFight(); renderPanel(); keepAwake();
}
function renderPanel() {
  const t = tab === "fight" ? "skills" : tab;
  $("#panel").innerHTML = { skills: skillsView, gear: gearView, log: logView, more: moreView }[t]();
  if (t === "more" && moreTab === "records") loadRecords();
}

// Checkboxes are named has_...: "bench" is already the lift on the create form.
const gearFields = (c) => { const num = (k, l) => `<label>${l}<input name="${k}" type="number" inputmode="decimal" step="any" value="${lb(c[k])}" required></label>`, chk = (k, l) => `<label class="check full"><input type="checkbox" name="has_${k}" ${c[k] ? "checked" : ""}>${l}</label>`;
  return `<div class="form">${num("bar", "Bar")}${num("maxLoad", "Heaviest load, bar included")}${num("step", "Smallest jump on the bar")}<span></span>${num("dbMin", "Lightest dumbbell")}${num("dbMax", "Heaviest dumbbell")}${num("dbStep", "Dumbbell steps")}<span></span>${chk("bench", "I have an adjustable bench")}${chk("pullBar", "I have a pull-up bar")}</div>`; };
function createView() {
  const f = [["squat", "Squat"], ["bench", "Bench"], ["deadlift", "Deadlift"], ["press", "Overhead Press"]], u = newUnit, seg = (k, l) => `<button type="button" data-act="new-unit" data-id="${k}" aria-pressed="${u === k}">${l}</button>`;
  return `${installNote()}<div class="box stack"><h1>Create your character</h1>
    <p>IronQuest runs the nSuns 5-day barbell program. Every set you finish hits a monster, and your lifts level up from 1 to 99. You need a barbell, a rack and dumbbells.</p>
    <button type="button" class="link" style="justify-self:start" data-act="restore">I already have a backup file</button>
    <form id="create" class="stack"><label>Name<input name="name" maxlength="20" placeholder="Adventurer" autocomplete="off" value="${esc(draft.name)}"></label>
    <div class="seg" role="group" aria-label="Units">${seg("lb", "Pounds")}${seg("kg", "Kilograms")}</div>
    <h3>Your lifts</h3><p class="sm">Enter a recent best for each one: a one-rep max, or a weight you lifted for a few reps. The program starts from 90% of the estimated max.</p>
    ${f.map(([k, v]) => `<div class="well stack"><h3>${v}</h3><div class="form"><label>Weight (${u})<input name="${k}" type="number" inputmode="decimal" min="1" max="${UNITS[u].max}" step="any" value="${esc(draft[k])}" required></label>
      <label>Reps<input name="${k}_r" type="number" inputmode="numeric" min="1" max="12" value="${esc(draft[k + "_r"] ?? 1)}" required></label></div><p class="sm dim" data-est="${k}">&nbsp;</p></div>`).join("")}
    <h3>Your equipment (${u})</h3><p class="sm">Weights are only suggested if you can load them. Dumbbell weights are per hand. You can change all of this later.</p>${gearFields(defaults(u))}
    <button class="go big">Begin</button></form></div>`;
}
/** Estimated max from the create form, rounded to a whole pound or half a kilogram. */
const formMax = (w, r) => (newUnit === "kg" ? Math.round(est(w, r) * 2) / 2 : Math.round(est(w, r)));
const est = (w, r) => (r <= 1 ? w : w * (1 + r / 30));

function renderFight() {
  const el = $("#fight");
  if (!S.created) { el.innerHTML = createView(); return; }
  if (!ses()) { el.innerHTML = homeView(); return; }
  if (!arena.firstChild || !el.contains(arena)) drawFoe(S.foe, ses().day);
  const d = C.days[ses().day];
  el.innerHTML = `<div id="slot"></div>
    <div id="rest" class="box" hidden><span class="time" role="timer"></span><button class="slim" data-act="rest-add" data-v="-15" aria-label="15 seconds less">-15</button><button class="slim" data-act="rest-add" data-v="15" aria-label="15 seconds more">+15</button><button class="slim" data-act="rest-stop">Skip</button></div>
    ${setCard()}
    <div id="chat" aria-live="polite">${chat.slice(-30).map((c) => `<div>${c}</div>`).join("")}</div>
    <div class="box stack"><div class="row between"><h3>${esc(d.name)}</h3><span class="sm dim">Week ${ses().week}, day ${ses().day + 1}</span></div>
      ${["main", "second"].map((k) => { const l = ses().sets.filter((x) => x.kind === k); return `<div class="stack" style="gap:5px"><span class="sm">${esc(l[0].name)}</span>${pips(l)}</div>`; }).join("")}
    </div>
    <h3>Quests</h3>${ses().quests.map(questCard).join("")}
    ${ses().potion ? `<p class="sm dim">Active: ${esc(byId(C.potions, ses().potion).name)}</p>` : potionRow()}
    <div class="row between"><button data-act="undo" ${S.undo ? "" : "disabled"}>Undo last set</button><button data-act="finish">Finish workout</button></div>`;
  $("#slot").replaceWith(arena); const c = $("#chat"); c.scrollTop = c.scrollHeight; Rest.tick();
}
const pips = (l) => { const now = l.findIndex((x) => !x.result); return `<div class="pips">${l.map((x, i) => `<span class="pip ${x.result || ""} ${i === now ? "now" : ""}" title="${wt(x.weight)} x ${x.target}${x.plus ? "+" : ""}">${x.result === "skip" ? "-" : x.reps ?? x.target + (x.plus ? "+" : "")}</span>`).join("")}</div>`; };
function potionRow() {
  const have = C.potions.filter((p) => S.potions[p.id] > 0); if (!have.length) return "";
  return `<div class="row wrap">${have.map((p) => `<button class="slim row" data-act="drink" data-id="${p.id}" title="${esc(p.desc)}"><img alt="" width="24" src="${potionUrl(p.id)}">Drink ${esc(p.name)}</button>`).join("")}</div>`;
}

function setCard() {
  const q = focus === "main" ? null : ses().quests[focus], wi = q ? -1 : warmNow();
  if (wi >= 0) {
    const w = ses().warmups, x = w[wi];
    return `<div class="paper stack"><div class="row between"><h3>Warm-up: ${esc(ses().sets[0].name)}</h3><span class="sm dim">${wi + 1} of ${w.length}</span></div>
      <div><div class="weight">${wt(x.weight)} <small>× ${x.reps}</small></div><p class="sm dim">${plates(x.weight)}</p></div>
      <p class="sm">Easy and optional. Warm-ups don't hit, and can't be failed. Your first real set is ${wt(ses().sets[0].weight)}.</p>
      <button class="go big" data-act="warm">Done</button><button class="link" style="justify-self:start" data-act="warm-skip">Skip the warm-up</button></div>`;
  }
  const list = q ? q.sets : ses().sets, i = list.findIndex((x) => !x.result);
  if (i < 0) {
    const left = ses().quests.findIndex((x) => questNow(x) >= 0), m = mainNow();
    if (q && m >= 0) return `<div class="paper stack"><h2>Quest done</h2><p>${esc(q.next)}</p><button class="go big" data-act="focus" data-i="main">Back to main lifts</button></div>`;
    return `<div class="paper stack"><h2>${q ? "Quest done" : "Main lifts done"}</h2><p>${q ? esc(q.next) : left >= 0 ? "Quests below give Slayer XP, gold and extra hits. Finish all three for bonus loot." : "Everything is logged. Nice work."}</p>
      ${left >= 0 ? `<button class="go big" data-act="focus" data-i="${left}">Next quest</button>` : ""}<button class="${left >= 0 ? "" : "go big"}" data-act="finish">Finish workout</button></div>`;
  }
  const x = list[i], group = q ? list : list.filter((y) => y.kind === x.kind), pos = group.indexOf(x) + 1;
  const time = q?.kind === "time", mv = q && moveOf(q.move), side = mv?.perSide ? " each side" : "";
  if (reps === null) reps = x.target;
  const head = `<div class="row between"><h3>${esc(x.name)}</h3><span class="sm dim">Set ${pos} of ${group.length}</span></div>`;
  if (failing) return `<div class="paper stack">${head}<p>${time ? "How many seconds did you hold?" : "How many reps did you get?"}</p>
    <div class="repgrid">${(time ? [0, ...Array.from({ length: Math.ceil(x.target / 5) - 1 }, (_, k) => (k + 1) * 5)] : Array.from({ length: x.target }, (_, k) => k)).map((r) => `<button class="no" data-act="fail-reps" data-v="${r}">${r}</button>`).join("")}</div>
    <button data-act="fail-cancel">Cancel</button></div>`;
  const load = !q || q.kind === "bar" ? `${wt(x.weight)}` : q.kind === "db" ? `${wt(x.weight)}` : "<small>Bodyweight</small>";
  const sub = !q || q.kind === "bar" ? plates(x.weight) : q.kind === "db" ? (["goblet", "pullover", "tri_ext", "db_row"].includes(q.move) ? "One dumbbell" : "In each hand") : "";
  const untouched = q && !q.sets.some((y) => y.result), fresh = untouched && (q.kind === "db" || q.kind === "bar");
  const lad = untouched && mv.ladder && q.rung != null ? mv.ladder : null, inc = time ? 5 : 1;
  return `<div class="paper stack">${head}
    ${x.special ? `<div class="row wrap"><span class="badge">SPECIAL</span><span class="sm">One hit per rep. Get as many clean reps as you can.</span></div>` : x.plus ? `<p class="sm">As many clean reps as you can, ${x.target} or more.</p>` : ""}
    <div><div class="weight">${load} <small>× ${x.target}${x.plus ? "+" : ""}${time ? " sec" : ""}${side}</small></div><p class="sm dim">${sub}${x.capped ? " (your plate limit; the program asked for more)" : ""}</p></div>
    ${q ? `<p class="sm">${esc(mv.how)}</p>` : ""}
    ${fresh ? `${q.first ? `<p class="sm"><b>First time:</b> this weight is a guess from your maxes. Pick one you could do for about ${x.target + 2} reps.</p>` : ""}<div class="step"><button data-act="qw" data-d="-1" aria-label="Lighter">-</button><b>${lb(q.weight)}</b><button data-act="qw" data-d="1" aria-label="Heavier">+</button></div>` : ""}
    ${lad ? `${q.first ? `<p class="sm"><b>First time:</b> choose a version and a number you could do with a little left over.</p><div class="step"><button data-act="tune" data-r="0" data-t="${-inc}" aria-label="${time ? "Less time" : "Fewer reps"}" ${q.target <= mv.lo ? "disabled" : ""}>-</button><b>${q.target}</b><button data-act="tune" data-r="0" data-t="${inc}" aria-label="${time ? "More time" : "More reps"}" ${q.target >= mv.hi ? "disabled" : ""}>+</button></div>` : ""}
      <div class="row"><button class="slim grow" data-act="tune" data-r="-1" data-t="0" ${q.rung < 1 ? "disabled" : ""}>Easier version</button><button class="slim grow" data-act="tune" data-r="1" data-t="0" ${q.rung >= lad.length - 1 ? "disabled" : ""}>Harder version</button></div>` : ""}
    ${x.plus ? `<div class="step"><button data-act="reps" data-v="-1" aria-label="One rep fewer" ${reps <= x.target ? "disabled" : ""}>-</button><b aria-live="polite">${reps}</b><button data-act="reps" data-v="1" aria-label="One rep more">+</button></div>${x.target === 1 ? `<p class="sm">${amrapHint(x.lift, reps)} ${recordHint(x)}</p>` : ""}` : ""}
    <div class="pair"><button class="no big" data-act="fail">Fail</button><button class="go big" data-act="done">Complete</button></div>
    <div class="row between"><button class="link" data-act="skip">Skip this set</button>${q && mainNow() >= 0 ? `<button class="link" data-act="focus" data-i="main">Back to main lifts</button>` : ""}</div></div>`;
}
function questCard(q, i) {
  const started = q.sets.some((x) => x.result), done = questNow(q) < 0, clean = q.sets.every((x) => x.result === "done");
  return `<div class="box quest ${focus === i ? "on" : ""}"><div class="row between"><h3>${esc(q.name)}</h3>${done ? `<span class="sm ${clean ? "good" : "dim"}">${clean ? "Complete" : "Finished"}</span>` : ""}</div>
    <div class="row between wrap"><span class="sm">${questLoad(q)}, 3 × ${q.target}${unitOf(q)}</span>${pips(q.sets)}</div>
    ${done ? `<p class="sm dim">${esc(q.next)}</p>` : `<div class="row">${focus === i ? `<span class="sm dim grow">In progress above</span>` : `<button class="slim grow" data-act="focus" data-i="${i}">${started ? "Continue" : "Start quest"}</button>`}${started || !S.swaps[i].length ? "" : `<button class="slim" data-act="reroll" data-i="${i}">Swap</button>`}</div>`}</div>`;
}

const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const installed = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
let installEvent = null;
/** Safari deletes a site's data after 7 days without a visit. Home Screen apps are exempt, but keep a separate save. */
function installNote() {
  if (!iOS || installed()) return "";
  return `<div class="paper stack"><h2>${S.created ? "Move to your Home Screen" : "First, add this to your Home Screen"}</h2><p>Safari deletes a website's saved data after 7 days without a visit. It leaves Home Screen apps alone, and they work without a signal.</p>
    <ol>${S.created ? "<li>Save a backup below.</li>" : ""}<li>Tap Share, then Add to Home Screen.</li><li>Open IronQuest from there${S.created ? ", then choose “I already have a backup file”" : " and create your character"}. It keeps its own save, separate from Safari's.</li></ol>${S.created ? `<button data-act="backup">Save a backup</button>` : ""}</div>`;
}

function homeView() {
  const p = S.plan[S.day], d = C.days[S.day], b = S.bosses[p.bossId];
  const unsaved = S.workouts - (S.backup?.workouts ?? 0);
  return `${installNote()}${unsaved >= 10 ? `<div class="paper stack"><p>Your last ${unsaved} workouts are only saved in this browser.</p><button data-act="backup">Save a backup</button></div>` : ""}${S.breakDays ? `<div class="paper stack"><h2>Welcome back</h2><p>It has been ${S.breakDays} days since your last workout. Starting about 10% lighter makes the first week back safer, and the weight returns quickly.</p>
      <table><tr><th>Lift</th><th class="r">Now</th><th class="r">Lighter</th></tr>${["bench", "press", "squat", "deadlift"].map((l) => `<tr><td>${esc(C.lifts[l])}</td><td class="r num">${lb(S.tm[l])}</td><td class="r num">${lb(S.lowered[l])}</td></tr>`).join("")}</table><p class="sm dim">These are training maxes in ${unit()}.</p>
      <div class="pair" style="grid-template-columns:1fr 1fr"><button data-act="break" data-v="0">Keep my weights</button><button class="go" data-act="break" data-v="1">Go lighter</button></div></div>` : ""}<div class="box stack"><div class="row between"><span class="sm dim">Week ${S.week}, day ${S.day + 1} of 5</span><span class="sm dim">${plural(S.workouts, "workout")}</span></div>
      <h1>${esc(p.name)}</h1><p>${esc(C.lifts[d.main])} up to ${wt(p.load)}, then ${esc(p.second)}.</p>
      <div class="well row"><img alt="" width="76" src="${bossUrl(p.bossId)}"><div class="grow stack" style="gap:6px"><h3>${esc(p.bossName)}</h3><p class="sm dim">${esc(bossDef(p.bossId).blurb)}</p>${b ? `<div class="hp"><i style="width:${(100 * b.hp) / b.maxHp}%"></i></div><span class="sm num">${b.hp} of ${b.maxHp} HP left</span>` : `<span class="sm">A fresh boss is waiting.</span>`}</div></div>
      <button class="go big" data-act="start">Start workout</button>
      <p class="sm dim">Quests: ${p.quests.map((m) => esc(moveOf(m).name)).join(", ")}</p></div>
    ${S.lastWeek ? `<div class="paper stack"><h3>Week ${S.lastWeekNo} results</h3>${weekTable(S.lastWeek)}</div>` : ""}
    <div class="box stack"><h3>This week</h3>${S.plan.map((x, i) => `<div class="row between"><span class="${i === S.day ? "" : "dim"}">${i < S.day ? "Done: " : ""}${esc(x.name)} + ${esc(x.second)}</span>${i === S.day ? `<span class="badge">Next</span>` : ""}</div>`).join("")}
      <button class="link" style="justify-self:start" data-act="skip-day">Skip this day</button></div>`;
}
const weekTable = (w) => `<table><tr><th>Lift</th><th class="r">Training max</th><th>Why</th></tr>${w.map((x) => `<tr><td>${esc(C.lifts[x.lift])}</td><td class="r num">${lb(x.new)} (${x.new === x.old ? "same" : signed(x.new - x.old)})</td><td>${esc(x.reason)}</td></tr>`).join("")}</table>`;

function skillsView() {
  return `<div class="box row between wrap"><div><h2>Combat ${S.combat}</h2><p class="sm dim">Total level ${S.totalLevel}</p></div><p class="sm">Gear: ${bonus(S.gear) || "no bonuses yet"}</p></div>
    <div class="skills">${S.skills.map((k) => { const max = k.level >= 99, pc = max ? 100 : (100 * (k.xp - k.from)) / (k.to - k.from);
      return `<div class="box skill"><img alt="" src="${skillUrl(k.id)}"><h3>${esc(k.name)}</h3><span class="lv">${k.level}</span><span class="sm dim num" style="grid-column:2/4">${n0(k.xp)} XP${max ? "" : `, ${n0(k.to - k.xp)} to go`}${k.maxHit ? `<br>Max hit ${k.maxHit}` : ""}</span><div class="bar" style="grid-column:1/4" role="img" aria-label="${Math.floor(pc)}% to the next level"><i style="width:${pc}%"></i></div></div>`; }).join("")}</div>
    <div class="paper stack"><h3>Training maxes</h3><table><tr><th>Lift</th><th class="r">TM</th><th>This week</th></tr>${["bench", "press", "squat", "deadlift"].map((l) => { const w = S.weekLifts[l];
      return `<tr><td>${esc(C.lifts[l])}</td><td class="r num">${wt(S.tm[l])}</td><td>${w.amrap == null ? "1+ set to come" : plural(w.amrap, "rep") + " on the 1+ set"}${w.fails ? `, ${plural(w.fails, "failed set")}` : ""}${S.stall[l] ? ". Held last week" : ""}</td></tr>`; }).join("")}</table>
      <p class="sm dim">Your training max is what the percentages use, about 90% of your true max. It changes at the end of each week.</p></div>`;
}

function gearView() {
  const seg = `<div class="seg"><button data-act="gear-tab" data-id="gear" aria-pressed="${gearTab === "gear"}">Equipment</button><button data-act="gear-tab" data-id="shop" aria-pressed="${gearTab === "shop"}">Shop</button></div>`;
  if (gearTab === "shop") return seg + shopView();
  const owned = C.items.filter((i) => i.slot === slot && S.owned.includes(i.id)).sort((a, b) => b.tier - a.tier || b.str - a.str), eq = S.equipped[slot];
  const pets = C.pets.filter((p) => S.log[p.id]);
  return seg + `<div class="box stack"><p class="sm">${bonus(S.gear) || "No bonuses yet"}</p><div class="slots">${C.slots.map((s) => { const it = S.equipped[s] && byId(C.items, S.equipped[s]); return `<button class="slot" data-act="slot" data-id="${s}" aria-pressed="${s === slot}">${it ? `<img alt="${esc(it.name)}" src="${itemUrl(it)}">` : ""}<span>${s[0].toUpperCase() + s.slice(1)}</span></button>`; }).join("")}</div></div>
    <div class="box stack"><h3>Your ${slot} items</h3>${owned.map((i) => `<div class="item"><img alt="" src="${itemUrl(i)}"><div><b>${esc(i.name)}</b><p class="sm dim">${bonus(i)}${i.req > S.combat ? `. Needs combat ${i.req}` : ""}${i.note ? ". " + esc(i.note) : ""}</p></div>${eq === i.id ? `<button class="slim" data-act="unequip" data-id="${slot}">Remove</button>` : `<button class="slim go" data-act="equip" data-id="${i.id}" ${i.req > S.combat ? "disabled" : ""}>Wear</button>`}</div>`).join("") || `<p class="dim">Nothing yet. Monsters drop gear, and the shop sells the basics.</p>`}</div>
    <div class="box stack"><h3>Potions</h3>${C.potions.map((p) => `<div class="item"><img alt="" src="${potionUrl(p.id)}"><div><b>${esc(p.name)}</b> × ${S.potions[p.id] || 0}<p class="sm dim">${esc(p.desc)}</p></div>${ses() && !ses().potion && S.potions[p.id] ? `<button class="slim go" data-act="drink" data-id="${p.id}">Drink</button>` : ""}</div>`).join("")}</div>
    ${pets.length ? `<div class="box stack"><h3>Pets</h3>${pets.map((p) => `<div class="item"><img alt="" src="${petUrl(p.id)}"><b>${esc(p.name)}</b><button class="slim" data-act="pet" data-id="${S.pet === p.id ? "" : p.id}">${S.pet === p.id ? "Dismiss" : "Follow me"}</button></div>`).join("")}</div>` : ""}`;
}
function shopView() {
  const items = C.items.filter((i) => i.source === "shop" && !S.owned.includes(i.id)), tiers = [...new Set(items.map((i) => i.tier))];
  const line = (img, name, sub, price, id, ok) => `<div class="item"><img alt="" src="${img}"><div><b>${esc(name)}</b><p class="sm dim">${sub}</p></div><button class="slim ${ok ? "go" : ""}" data-act="buy" data-id="${id}" ${ok ? "" : "disabled"}>${n0(price)}</button></div>`;
  return `<div class="box stack"><h3>Potions</h3><p class="sm dim">Each lasts one workout. Prices rise with your combat level.</p>${C.potions.map((p) => line(potionUrl(p.id), p.name, esc(p.desc), S.potionPrice, "potion_" + p.id, S.gold >= S.potionPrice)).join("")}</div>
    ${tiers.map((t) => { const l = items.filter((i) => i.tier === t), req = l[0].req; return `<div class="box stack"><div class="row between"><h3>${esc(l[0].name.split(" ")[0])}</h3>${S.combat < req ? `<span class="sm bad">Needs combat ${req}</span>` : ""}</div>${l.map((i) => line(itemUrl(i), i.name, bonus(i), i.price, i.id, S.gold >= i.price && S.combat >= req)).join("")}</div>`; }).join("")}
    <p class="sm dim">Better gear than Cobalt only comes from monsters.</p>`;
}

function logView() {
  const have = (id) => S.log[id] || 0;
  const cell = (id, name, img) => `<div class="well ${have(id) ? "" : "no"}"><img alt="" src="${img}"><span>${have(id) || !id.startsWith("pet_") ? esc(name) : "???"}</span>${have(id) > 1 ? `<span class="num">× ${have(id)}</span>` : ""}</div>`;
  const group = (t, sub, cells, ids) => `<div class="box stack"><div class="row between"><h3>${esc(t)}</h3><span class="sm num">${ids.filter(have).length}/${ids.length}</span></div>${sub ? `<p class="sm dim">${sub}</p>` : ""}<div class="coll">${cells}</div></div>`;
  const items = (f) => C.items.filter(f), all = [...C.items, ...C.pets, ...C.trophies].map((x) => x.id);
  const g = (t, sub, l, pets = []) => group(t, sub, l.map((i) => cell(i.id, i.name, itemUrl(i))).join("") + pets.map((p) => cell(p.id, p.name, petUrl(p.id))).join(""), [...l, ...pets].map((x) => x.id));
  return `<div class="box row between"><h2>Collection log</h2><span class="px">${all.filter(have).length}/${all.length}</span></div>
    ${C.days.map((d) => { const ids = d.bosses.map((b) => b.id);
      return `<div class="box stack"><h3>${esc(d.name)} bosses</h3><div class="coll">${d.bosses.map((b) => { const k = S.kills[b.id] || 0, seen = k || S.bosses[b.id]; return `<div class="well ${seen ? "" : "no"}"><img alt="" src="${bossUrl(b.id)}"><span>${seen ? esc(b.name) : "Not met yet"}</span><span class="num">${plural(k, "kill")}</span></div>`; }).join("")}</div></div>`
        + g(`${d.name} boss drops`, "", items((i) => ids.includes(i.source)), C.pets.filter((p) => ids.includes(p.source))); }).join("")}
    ${group("Trophies", "Beat your best estimated max on a 1+ set: 1, 5 and 15 records for each lift.", C.trophies.map((t) => `<div class="well ${have(t.id) ? "" : "no"}"><img alt="" src="${trophyUrl(t.tier)}"><span>${esc(t.name)}</span><span class="num">${Math.min(S.records[t.lift] || 0, t.need)}/${t.need}</span></div>`).join(""), C.trophies.map((t) => t.id))}
    ${g("Rare drops", "Any monster can drop these.", items((i) => i.source === "rare" || i.source === "epic"), C.pets.filter((p) => p.source === "any"))}
    ${g("Equipment", "", items((i) => i.source === "shop" || i.source === "drop"))}
    <div class="box stack"><h3>Monsters</h3><div class="coll">${C.mobs.map((m) => { const k = S.kills[m.id] || 0, seen = k || m.level <= S.combat; return `<div class="well ${seen ? "" : "no"}"><img alt="" src="${mobUrl(m)}"><span>${seen ? esc(m.name) : "Combat " + m.level}</span><span class="num">${plural(k, "kill")}</span></div>`; }).join("")}</div></div>`;
}

function moreView() {
  const seg = `<div class="seg"><button data-act="more-tab" data-id="records" aria-pressed="${moreTab === "records"}">Records</button><button data-act="more-tab" data-id="settings" aria-pressed="${moreTab === "settings"}">Settings</button></div>`;
  if (moreTab === "records") return seg + `<div id="rec" class="stack"><p class="dim">Loading...</p></div>`;
  const c = S.settings, chk = (k, l) => `<label class="check full"><input type="checkbox" name="${k}" ${c[k] ? "checked" : ""}>${l}</label>`, u = (k, l) => `<button data-act="unit" data-id="${k}" aria-pressed="${c.unit === k}" ${ses() ? "disabled" : ""}>${l}</button>`;
  return seg + `<form id="settings" class="box stack"><h3>Rest timer</h3><div class="form"><label>Rest between sets (seconds)<input name="rest" type="number" inputmode="numeric" step="5" value="${c.rest}" required></label><span></span>${chk("autoRest", "Start the timer after every set")}${chk("sound", "Sounds")}</div>
      <h3>Your equipment (${c.unit})</h3>${gearFields(c)}
      <h3>Workout</h3><div class="form">${chk("warmups", "Show warm-up sets")}</div>
      <p class="sm dim">Weight changes apply from your next workout. Dumbbell weights are per hand.</p><button class="go">Save settings</button></form>
    <div class="box stack"><h3>Units</h3><div class="seg" role="group" aria-label="Units">${u("lb", "Pounds")}${u("kg", "Kilograms")}</div><p class="sm dim">${ses() ? "Finish your workout to switch." : "Switching moves every weight to the nearest one you can load, so check your equipment afterwards."}</p></div>
    <form id="tms" class="box stack"><h3>Correct a training max</h3><p class="sm dim">Only needed if a number is wrong. The program moves these for you each week. The top value is ${wt(S.tmCap)} because of your plate limit.</p><div class="form"><label>Lift<select name="lift">${["bench", "press", "squat", "deadlift"].map((l) => `<option value="${l}">${esc(C.lifts[l])} (${lb(S.tm[l])})</option>`).join("")}</select></label><label>Training max (${unit()})<input name="tm" type="number" inputmode="decimal" step="any" required></label></div><button>Set training max</button></form>
    <div class="box stack"><h3>Your save</h3><p class="sm">Everything is kept in this browser, on this device, and nowhere else. Clearing the browser's data deletes it, so keep a backup file somewhere safe.</p>
      <p class="sm dim">${S.backup ? `Last backup: ${new Date(S.backup.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.` : "You haven't saved a backup yet."}</p>
      <div class="row wrap"><button class="go" data-act="backup">Save a backup</button><button data-act="restore">Restore a backup</button>${installEvent ? `<button data-act="install">Install as an app</button>` : ""}</div>
      <button class="link" style="justify-self:start" data-act="erase">Delete everything and start over</button></div>`;
}

// ---------- records ----------
async function loadRecords() {
  try { H ??= await get("history"); } catch { const r = $("#rec"); if (r) r.innerHTML = `<p class="bad">Couldn't load your records.</p>`; return; }
  const el = $("#rec"); if (!el) return;
  const lifts = ["bench", "press", "squat", "deadlift"], date = (t) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  el.innerHTML = `<div class="paper stack"><h3>Training max by week (${unit()})</h3><div class="charts">${lifts.map((l) => `<div class="chart" data-lift="${l}"></div>`).join("")}</div>
      <details><summary class="sm">Show as a table</summary><div class="scroll"><table><tr><th>Week</th><th>Lift</th><th class="r">TM</th><th>Why</th></tr>${[...H.tm].reverse().map((x) => `<tr><td>${x.week}</td><td>${esc(C.lifts[x.lift])}</td><td class="r num">${lb(x.new)}</td><td>${esc(x.reason)}</td></tr>`).join("")}</table></div></details></div>
    <div class="box stack"><h3>1+ sets</h3><table><tr><th>Lift</th><th class="r">Best est. max</th><th class="r">Records</th></tr>${lifts.map((l) => `<tr><td>${esc(C.lifts[l])}</td><td class="r num">${n0(S.best[l])} ${unit()}</td><td class="r num">${S.records[l] || 0}</td></tr>`).join("")}</table>${H.amraps.length ? `<table><tr><th>Date</th><th>Lift</th><th class="r">Set</th><th class="r">Est. max</th></tr>${[...H.amraps].reverse().slice(0, 16).map((x) => `<tr><td>${date(x.ts)}</td><td>${esc(C.lifts[x.lift])}</td><td class="r num">${lb(x.weight)} × ${x.reps}</td><td class="r num">${x.reps ? n0(est(x.weight, Math.min(x.reps, 10))) : "-"}</td></tr>`).join("")}</table>` : `<p class="dim">Your heaviest sets will show up here.</p>`}</div>
    <div class="box stack"><h3>Quest movements</h3>${Object.keys(S.moves).length ? `<table><tr><th>Movement</th><th>Next time</th><th class="r">Visits</th></tr>${Object.entries(S.moves).map(([id, m]) => { const v = moveOf(id); return `<tr><td>${esc(v.ladder ? v.ladder[m.rung] : v.name)}</td><td class="num">${v.kind === "db" || v.kind === "bar" ? wt(m.weight) + ", " : ""}3 × ${m.target}${v.kind === "time" ? " sec" : ""}</td><td class="r num">${m.times}</td></tr>`; }).join("")}</table>` : `<p class="dim">Finish a quest to start tracking its weight.</p>`}</div>
    <div class="box stack"><h3>Recent workouts</h3>${H.sessions.map((x) => { const y = x.summary; return `<div class="well"><div class="row between"><b>${esc(C.days[x.day].name)}</b><span class="sm dim">${date(x.started)}, week ${x.week}</span></div><p class="sm">${y.done} of ${y.total} sets, ${y.failed} failed, ${plural(y.quests, "quest")}. ${n0(y.damage)} damage, ${plural(y.kills.length, "kill")}, ${n0(y.gold)} gold.</p>${y.loot.length ? `<p class="sm dim">${esc(y.loot.join(", "))}</p>` : ""}</div>`; }).join("") || `<p class="dim">No workouts yet.</p>`}</div>`;
  for (const l of lifts) drawChart($(`[data-lift=${l}]`, el), C.lifts[l], H.tm.filter((x) => x.lift === l));
}
/** One small line chart per lift: one series, its own scale, no legend needed. */
function drawChart(el, title, rows) {
  const last = new Map(); for (const r of rows) last.set(r.week, r);
  const pts = [...last.values()], W = 260, HH = 130, L = 34, R = 38, T = 10, B = 22;
  const vs = pts.map((p) => p.new), lo = Math.floor((Math.min(...vs) - 5) / 10) * 10, hi = Math.ceil((Math.max(...vs) + 5) / 10) * 10, w0 = pts[0].week, w1 = Math.max(pts.at(-1).week, w0 + 4);
  const X = (w) => L + ((w - w0) / (w1 - w0)) * (W - L - R), Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (HH - T - B), end = pts.at(-1);
  el.innerHTML = `<b class="sm">${esc(title)}</b><svg viewBox="0 0 ${W} ${HH}" role="img" aria-label="${esc(title)} training max, ${lb(pts[0].new)} to ${wt(end.new)}">
    ${[lo, (lo + hi) / 2, hi].map((v) => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="#c9b88a" stroke-width="1"/><text x="${L - 5}" y="${Y(v) + 4}" text-anchor="end">${lb(v)}</text>`).join("")}
    <text x="${L}" y="${HH - 5}">Week ${w0}</text><text x="${W - R}" y="${HH - 5}" text-anchor="end">${w1}</text>
    <line class="cross" y1="${T}" y2="${HH - B}" stroke="#5f4d30" stroke-width="1" visibility="hidden"/>
    <polyline fill="none" stroke="#8c2d20" stroke-width="2" stroke-linejoin="round" points="${pts.map((p) => `${X(p.week)},${Y(p.new)}`).join(" ")}"/>
    <circle class="dot" cx="${X(end.week)}" cy="${Y(end.new)}" r="4" fill="#8c2d20" stroke="#e6d8b2" stroke-width="2"/><text class="endv" x="${X(end.week) + 8}" y="${Y(end.new) + 4}" style="fill:#2c2114">${lb(end.new)}</text></svg><div class="tip"></div>`;
  const svg = $("svg", el), tip = $(".tip", el), cross = $(".cross", el), dot = $(".dot", el);
  const show = (e) => {
    const r = svg.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * W, p = pts.reduce((a, b) => (Math.abs(X(b.week) - x) < Math.abs(X(a.week) - x) ? b : a));
    cross.setAttribute("x1", X(p.week)); cross.setAttribute("x2", X(p.week)); cross.setAttribute("visibility", "visible"); dot.setAttribute("cx", X(p.week)); dot.setAttribute("cy", Y(p.new));
    tip.textContent = `Week ${p.week}: ${wt(p.new)}`; tip.style.display = "block";
    const half = tip.offsetWidth / 2; tip.style.left = Math.min(r.width - half, Math.max(half, (X(p.week) / W) * r.width)) + "px"; tip.style.top = r.top - el.getBoundingClientRect().top + (Y(p.new) / HH) * r.height - 10 + "px";
  };
  const hide = () => { cross.setAttribute("visibility", "hidden"); tip.style.display = "none"; dot.setAttribute("cx", X(end.week)); dot.setAttribute("cy", Y(end.new)); };
  svg.addEventListener("pointermove", show); svg.addEventListener("pointerdown", show); svg.addEventListener("pointerleave", hide);
}

// ---------- dialogs ----------
// The browser reports a closed dialog a frame late. If the next one is already open by then, that report is not about it: hence the !d.open checks.
function ask(title, body, yes, no = "Cancel", danger = false) {
  return new Promise((res) => {
    const d = $("#dlg"); d.innerHTML = `<h2>${esc(title)}</h2><div class="stack">${body}</div><div class="row"><button class="${danger ? "no" : "go"} grow" value="1" ${danger ? "" : "autofocus"}>${esc(yes)}</button>${no ? `<button class="grow" value="0" ${danger ? "autofocus" : ""}>${esc(no)}</button>` : ""}</div>`;
    d.onclick = (e) => { const b = e.target.closest("button"); if (b) d.close(b.value); };
    d.onclose = () => { if (!d.open) res(d.returnValue === "1"); }; d.returnValue = "0"; d.showModal();
  });
}
/** Choose a replacement quest. Resolves to a move id, "" for a random one, or null to keep the current quest. */
function pickSwap(i) {
  return new Promise((res) => {
    const d = $("#dlg"), line = (o) => (o.kind === "db" ? `${wt(o.weight)}, ` : o.kind === "bar" ? `${wt(o.weight)} bar, ` : "Bodyweight, ") + `3 × ${o.target}${o.kind === "time" ? " sec" : ""}${o.first ? ", first time" : ""}`;
    d.innerHTML = `<h2>Swap ${esc(ses().quests[i].name)}</h2><p class="sm">Your progress on it is saved for next time.</p>
      <div class="stack">${S.swaps[i].map((o) => `<button class="swap" value="${o.move}"><span>${esc(o.name)}</span><small>${line(o)}${o.also.length ? `. Also on ${esc(o.also.join(", "))} day` : ""}</small></button>`).join("")}</div>
      <div class="row"><button class="grow" value="?">Surprise me</button><button class="grow" value="">Keep it</button></div>`;
    d.onclick = (e) => { const b = e.target.closest("button"); if (b) d.close(b.value); };
    d.onclose = () => { if (!d.open) res(d.returnValue === "" ? null : d.returnValue === "?" ? "" : d.returnValue); }; d.returnValue = ""; d.showModal();
  });
}
async function backUp() {
  let file; try { file = new File([JSON.stringify(await get("export"))], `ironquest-${new Date().toLocaleDateString("sv")}.json`, { type: "application/json" }); } catch (e) { console.error(e); return toast("Couldn't read your save. Reload the page and try again."); }
  const download = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch (e) { if (e.name === "AbortError") return; download(); } } else download();
  if (await post("backed-up")) render();
}
async function restore(file) {
  let text, s; try { if (file.size > 5e7) throw new GameError("That file is too big to be an IronQuest backup."); text = await file.text(); s = parseBackup(text).save[0].state; } catch (e) { return toast(e instanceof GameError ? e.message : "Couldn't read that file."); }
  const line = (x) => `<b>${esc(x.name)}</b>, week ${x.week}, ${plural(x.workouts, "workout")}`;
  if (!(await ask("Restore this backup?", `<p>From the file: ${line(s)}.</p>${S.created ? `<p>This replaces what is here now: ${line(S)}.</p>` : ""}`, "Restore"))) return;
  if (!(await post("restore", { text }))) return;
  sessionStorage.removeItem("iq-chat"); chat.length = 0; arena.innerHTML = ""; focus = "main"; failing = false; reps = null; tab = "fight"; render(); scrollTo(0, 0); toast("Backup restored."); navigator.storage?.persist?.();
}
async function finish() {
  const left = ses().sets.filter((x) => !x.result).length, any = [...ses().sets, ...ses().quests.flatMap((q) => q.sets)].some((x) => x.result === "done" || x.result === "fail");
  if (!any) { if (!(await ask("Leave this workout?", "<p>Nothing is logged yet, so this day stays next.</p>", "Leave"))) return; }
  else if (left && !(await ask("Finish early?", `<p>${plural(left, "set")} will count as skipped. Skipped sets are not failures, but if the 1+ set is one of them, that lift's weight holds.</p>`, "Finish"))) return;
  const j = await post("finish", { session: ses().id }); if (!j) return;
  playId++; arena.innerHTML = ""; focus = "main"; failing = false; reps = null; render(); scrollTo(0, 0);
  if (!any) return;
  const x = j.extra, wk = j.events.some((e) => e.type === "week");
  if (wk) say(`<span class="lvl">Week ${S.lastWeekNo} complete.</span>`);
  await ask("Workout complete", `<table>${Object.entries(x.xp).map(([k, v]) => `<tr><td>${esc(C.lifts[k])}</td><td class="r num">+${n0(v)} XP</td></tr>`).join("")}<tr><td>Damage</td><td class="r num">${n0(x.damage)}</td></tr><tr><td>Gold</td><td class="r num">${n0(x.gold)}</td></tr></table>
    <p>${x.kills.length ? "Defeated: " + esc(x.kills.join(", ")) + "." : "Nothing fell today, but it all has less health now."}</p>${x.loot.length ? `<p class="lvl">Loot: ${esc(x.loot.join(", "))}</p>` : ""}${wk ? `<div class="paper stack"><h3>Week ${S.lastWeekNo} results</h3>${weekTable(S.lastWeek)}</div>` : ""}`, "Done", "");
}
async function logSet(result, r) {
  const quest = focus === "main" ? null : focus, list = quest === null ? ses().sets : ses().quests[quest].sets, index = list.findIndex((x) => !x.result);
  if (index < 0) return;
  const j = await post("set", { session: ses().id, quest, index, result, reps: r }); if (!j) return;
  failing = false; reps = null; Rest.beeped = null;
  if (focus === "main" && mainNow() < 0) failing = false;
  render(); play(j.events);
}

// ---------- events ----------
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]"); if (!b || b.disabled) return;
  const id = b.dataset.id, v = +b.dataset.v, simple = async (path, body, msg) => { const j = await post(path, body); if (j) { if (msg) say(msg); render(); } };
  switch (b.dataset.act) {
    case "tab": tab = id; render(); scrollTo(0, 0); break;
    case "gear-tab": gearTab = id; renderPanel(); break;
    case "more-tab": moreTab = id; renderPanel(); break;
    case "slot": slot = id; renderPanel(); break;
    case "start": { const j = await post("start"); if (j) { focus = "main"; failing = false; reps = null; tab = "fight"; arena.innerHTML = ""; render(); scrollTo(0, 0); say(`${esc(S.foe.name)} blocks your way.`); } break; }
    case "done": logSet("done", currentSet().plus ? reps : null); break;
    case "fail": if (currentSet().target <= 1) logSet("fail", 0); else { failing = true; renderFight(); } break;
    case "fail-reps": logSet("fail", v); break;
    case "fail-cancel": failing = false; renderFight(); break;
    case "skip": logSet("skip", null); break;
    case "reps": reps = Math.min(60, Math.max(currentSet().target, reps + v)); renderFight(); break;
    case "focus": focus = b.dataset.i === "main" ? "main" : +b.dataset.i; failing = false; reps = null; renderFight(); scrollTo({ top: 0, behavior: "smooth" }); break;
    case "reroll": { const i = +b.dataset.i, move = await pickSwap(i); if (move != null) { reps = null; await simple("reroll", { quest: i, move }); } break; }
    case "qw": { const q = ses().quests[focus]; await simple("quest-weight", { quest: focus, weight: q.weight + b.dataset.d * (q.kind === "bar" ? S.settings.step : S.settings.dbStep) }); break; }
    case "tune": { const q = ses().quests[focus]; if (await post("quest-tune", { quest: focus, rung: q.rung + +b.dataset.r, target: q.target + +b.dataset.t })) { reps = null; render(); } break; }
    case "warm": case "warm-skip": { const skip = b.dataset.act === "warm-skip"; if (await post("warmup", { session: ses().id, index: warmNow(), skip })) { Rest.beeped = null; say(skip ? "You skip the warm-up." : "Warm-up set done."); render(); } break; }
    case "break": { const low = v === 1; if (await post("break", { lower: low })) { say(low ? "Training maxes lowered 10%. Welcome back." : "You keep your weights. Welcome back."); render(); } break; }
    case "undo": { const j = await post("undo"); if (j) { playId++; failing = false; reps = null; Rest.mem = { key: Rest.key(), add: 0, off: true }; Rest.store(); arena.innerHTML = ""; if (focus !== "main" && questNow(ses().quests[focus]) < 0) focus = "main"; say("Last set undone."); render(); } break; }
    case "finish": finish(); break;
    case "skip-day": if (await ask("Skip this day?", `<p>${esc(S.plan[S.day].name)} moves to next week. Lifts whose 1+ set you skip keep their weight.</p>`, "Skip day")) await simple("skip-day"); break;
    case "equip": await simple("equip", { id }); break;
    case "unequip": await simple("unequip", { id }); break;
    case "pet": await simple("pet", { id }); arena.innerHTML = ""; if (ses()) renderFight(); break;
    case "buy": await simple("buy", { id }, `You buy: ${esc(id.startsWith("potion_") ? byId(C.potions, id.slice(7)).name : byId(C.items, id).name)}.`); break;
    case "drink": await simple("drink", { id }, `You drink the ${esc(byId(C.potions, id).name)}.`); break;
    case "new-unit": draft = Object.fromEntries(new FormData($("#create"))); newUnit = id; renderFight(); showEstimates($("#create")); break;
    case "unit": if (id !== unit() && (await ask(`Switch to ${id === "kg" ? "kilograms" : "pounds"}?`, "<p>Your training maxes, quest weights and equipment move to the nearest weights in the new unit.</p>", "Switch"))) await simple("unit", { unit: id }); break;
    case "backup": await backUp(); break;
    case "restore": { const f = $("#file"); f.value = ""; f.click(); break; }
    case "install": { const e = installEvent; installEvent = null; await e.prompt(); renderPanel(); break; }
    case "erase": if (await ask("Delete everything?", `<p>${esc(S.name)}, every workout and every record will be gone from this browser. This can't be undone, so save a backup first if you might want it.</p>`, "Delete it all", "Keep it", true)) { if (await post("erase")) { draft = {}; chat.length = 0; sessionStorage.removeItem("iq-chat"); arena.innerHTML = ""; tab = "fight"; render(); scrollTo(0, 0); } } break;
    case "rest-add": Rest.bump(v); break;
    case "rest-stop": Rest.stop(); break;
  }
});
function showEstimates(f) {
  const { inc } = UNITS[newUnit], bar = +f.bar.value || 0;
  for (const p of f.querySelectorAll("[data-est]")) { const k = p.dataset.est, w = +f[k].value, m = formMax(w, +f[k + "_r"].value || 1); p.textContent = w && m >= bar ? `Estimated max ${lb(m)} ${newUnit}, training max ${lb(Math.ceil(+((m * 0.9) / inc).toFixed(6)) * inc)} ${newUnit}` : "\u00a0"; }
}
const currentSet = () => (focus === "main" ? ses().sets : ses().quests[focus].sets).find((x) => !x.result);
document.addEventListener("input", (e) => {
  const f = e.target.closest("#create"); if (!f) return;
  showEstimates(f);
});
const gearOf = (d) => ({ ...Object.fromEntries(["bar", "maxLoad", "step", "dbMin", "dbMax", "dbStep"].map((k) => [k, +d[k]])), bench: !!d.has_bench, pullBar: !!d.has_pullBar });
$("#file").addEventListener("change", (e) => { const f = e.target.files[0]; if (f) restore(f); });
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvent = e; if (S?.created && tab === "more" && moreTab === "settings") renderPanel(); });
document.addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target, d = Object.fromEntries(new FormData(f));
  if (f.id === "create") {
    const max = Object.fromEntries(["bench", "press", "squat", "deadlift"].map((l) => [l, formMax(+d[l], +d[l + "_r"])]));
    if (await post("create", { name: d.name, max, settings: { ...defaults(newUnit), ...gearOf(d) } })) { navigator.storage?.persist?.(); say(`Welcome to IronQuest, ${esc(S.name)}.`); render(); scrollTo(0, 0); }
  } else if (f.id === "settings") {
    const s = { ...gearOf(d), rest: +d.rest }; for (const k of ["autoRest", "sound", "warmups"]) s[k] = !!d[k];
    if (await post("settings", s)) { render(); toast("Settings saved."); }
  } else if (f.id === "tms") { if (await post("tm", { lift: d.lift, tm: +d.tm })) { render(); toast(`${C.lifts[d.lift]} training max is now ${wt(S.tm[d.lift])}.`); } }
});

(async () => {
  try { S = await get("state"); if (S.created && ses() && mainNow() < 0) { const i = ses().quests.findIndex((q) => questNow(q) >= 0 && q.sets.some((x) => x.result)); if (i >= 0) focus = i; } render(); }
  catch (e) { $("#fight").innerHTML = `<div class="box stack"><h2>Your save can't be opened</h2><p>IronQuest keeps your character in this browser's storage, and the browser isn't allowing that. Private windows and strict privacy settings can cause it. Reload the page, or open it in a normal window.</p></div>`; console.error(e); }
})();

// Works offline. A newer version downloads in the background; the open page carries on, and the next visit gets the new one (see sw.js).
navigator.serviceWorker?.register("sw.js").catch((e) => console.warn("Offline use is not available:", e));
