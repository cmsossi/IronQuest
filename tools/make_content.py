"""One-time: turned the server version's Content.cs and /api/catalog into docs/content.js. Usage: make_content.py Content.cs catalog.json"""
import json, re, sys
cs = open(sys.argv[1], encoding='utf-8').read(); cat = json.load(open(sys.argv[2], encoding='utf-8'))
J = lambda o: json.dumps(o, ensure_ascii=False)
block = lambda a, b: cs[cs.index(a):cs.index(b, cs.index(a))]
def args(s):  # split a C# argument list at top-level commas
    out, depth, q, cur = [], 0, False, ''
    for ch in s:
        if ch == '"': q = not q
        if not q and ch in '[(': depth += 1
        if not q and ch in '])': depth -= 1
        if ch == ',' and not q and depth == 0: out.append(cur.strip()); cur = ''
        else: cur += ch
    return out + [cur.strip()]
val = lambda x: json.loads(re.sub(r'^\.', '0.', x)) if x not in ('true', 'false') else x == 'true'
moves = []
for m in re.finditer(r'new\((.*?)\),\n', block('Moves =', 'Mobs =').replace('),\n', '),\n') , re.S):
    a = args(' '.join(m[1].split())); named = {k: True for k in ('PerSide', 'PullBar') if any(x == k + ': true' for x in a)}; a = [x for x in a if ': true' not in x]
    k = ['id', 'name', 'kind', 'slot', 'groups', 'lo', 'hi', 'lift', 'factor', 'bench', 'how', 'ladder']; d = dict(zip(k, map(val, a))); d['ladder'] = d.get('ladder'); d['perSide'] = 'PerSide' in named; d['pullBar'] = 'PullBar' in named; moves.append(d)
chk = {m['id']: m for m in cat['moves']}
assert len(moves) == len(chk) and all(all(m[k] == chk[m['id']][k] for k in ('name', 'kind', 'how', 'perSide', 'lo', 'hi', 'ladder')) for m in moves), 'moves do not match the catalog'
rows = lambda l: '[\n' + ''.join('  ' + J(x) + ',\n' for x in l) + ']'
out = f'''// Game data. The set table is the nSuns 5-day LP, from the original author's spreadsheet linked on thefitness.wiki.
export const LIFTS = ["bench", "press", "squat", "deadlift"];
export const LIFT_NAMES = {J(cat['lifts'])};
export const SLOTS = {J(cat['slots'])};

// One prescribed set: s(fraction of the training max, reps, "+" set).
const s = (pct, reps, plus = false) => ({{ pct, reps, plus }});
const heavy = (r5, r7, r8, r9) => [s(.75, 5), s(.85, 3), s(.95, 1, true), s(.90, 3), s(.85, r5), s(.80, 3), s(.75, r7), s(.70, r8), s(.65, r9, true)];
const second = (a, b, top, first) => [s(a, first), s(b, 5), s(top, 3), s(top, 5), s(top, 7), s(top, 4), s(top, 6), s(top, 8)];
const volume = [s(.65, 8), s(.75, 6), s(.85, 4), s(.85, 4), s(.85, 4), s(.80, 5), s(.75, 6), s(.70, 7), s(.65, 8, true)];
const SETS = [[volume, second(.50, .60, .70, 6), "chest"], [heavy(3, 5, 5, 5), second(.50, .60, .70, 5), "legs"], [heavy(3, 5, 5, 5), second(.40, .50, .60, 6), "shoulders"],
  [heavy(3, 3, 3, 3), second(.35, .45, .55, 5), "back"], [heavy(5, 5, 3, 5), second(.40, .50, .60, 6), "arms"]];
export const DAYS = {rows(cat['days'])}.map((d, i) => ({{ ...d, mainSets: SETS[i][0], secondSets: SETS[i][1], group: SETS[i][2] }}));

// Quest movements. groups: the days they can appear on. kind: db (weight per hand), bar, body (reps), time (seconds).
// factor times the lift's training max gives the suggested starting weight.
export const MOVES = {rows(moves)};

export const MOBS = {rows(cat['mobs'])};

// Combat level needed for each gear tier, Bronze to Drakebone.
export const TIER_REQ = {J([1, 15, 30, 50, 70, 90])};
export const ITEMS = {rows(cat['items'])};
export const POTIONS = {rows(cat['potions'])};
export const TROPHIES = {rows(cat['trophies'])};
export const PETS = {rows(cat['pets'])};

const index = (l) => new Map(l.map((x) => [x.id, x]));
export const ITEM = index(ITEMS), MOVE = index(MOVES), PET = index(PETS), POTION = index(POTIONS), MOB = index(MOBS), TROPHY = index(TROPHIES), BOSS = index(DAYS.flatMap((d) => d.bosses));
'''
open('docs/content.js', 'w', encoding='utf-8', newline='\n').write(out); print(len(moves), 'moves,', len(cat['items']), 'items,', len(cat['mobs']), 'monsters,', len(cat['pets']), 'pets')
