"""Drives a separate, throwaway Chrome (never your own profile) to check what a page can't check itself: offline use, updates, the iPhone notice, backup files.
Usage: python tests/chrome.py [folder for screenshots]"""
import base64, functools, http.server, json, os, pathlib, shutil, socket, struct, subprocess, sys, tempfile, threading, time, urllib.request
ROOT = pathlib.Path(__file__).resolve().parent.parent; EXE = next(p for p in ('C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe') if os.path.exists(p))
SHOTS = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None; TMP = pathlib.Path(tempfile.mkdtemp(prefix='iq-', dir=SHOTS)); SITE = TMP / 'site' / 'game'; PORT = int(os.environ.get('PORT', 8111)); URL = f'http://127.0.0.1:{PORT}/game/'; bad = 0
shutil.copytree(ROOT / 'docs', SITE)   # served from a sub-folder, as GitHub Pages does
def ok(c, m):
    global bad; bad += not c; print('PASS ' if c else 'FAIL ', m, flush=True)
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.webmanifest': 'application/manifest+json'}
    def end_headers(s): s.send_header('Cache-Control', 'max-age=600'); super().end_headers()   # GitHub Pages lets browsers reuse files for 10 minutes
    def log_message(s, *a): pass
    def handle(s):
        try: super().handle()
        except ConnectionError: pass
def serve(): s = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(H, directory=str(TMP / 'site'))); threading.Thread(target=s.serve_forever, daemon=True).start(); return s
class Chrome:
    def __init__(s):
        s.p = subprocess.Popen([EXE, '--headless=new', '--disable-gpu', '--no-first-run', '--mute-audio', f'--user-data-dir={TMP / "profile"}', '--remote-debugging-port=0', '--window-size=1200,900', 'about:blank'], stderr=subprocess.DEVNULL)
        f = TMP / 'profile' / 'DevToolsActivePort'; end = time.time() + 20
        while not (f.exists() and '\n' in f.read_text()) and time.time() < end: time.sleep(.1)
        s.port = int(f.read_text().split()[0]); s.n = 0; s.log = []; t = next(x for x in json.load(urllib.request.urlopen(f'http://127.0.0.1:{s.port}/json')) if x['type'] == 'page'); path = t['webSocketDebuggerUrl'].split(str(s.port))[1]
        s.s = socket.create_connection(('127.0.0.1', s.port), 30); s.s.sendall(f'GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{s.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {base64.b64encode(os.urandom(16)).decode()}\r\nSec-WebSocket-Version: 13\r\n\r\n'.encode())
        s.f = s.s.makefile('rb')
        while s.f.readline() not in (b'\r\n', b''): pass
        for m in ('Page', 'Runtime', 'Log', 'Network'): s.cdp(m + '.enable')
    def recv(s):
        out = b''
        while True:
            a, b = s.f.read(2); n = b & 127; n = struct.unpack('>H', s.f.read(2))[0] if n == 126 else struct.unpack('>Q', s.f.read(8))[0] if n == 127 else n; d = s.f.read(n)
            if a & 15 in (0, 1): out += d
            if a & 128 and a & 15 in (0, 1): return json.loads(out)
    def cdp(s, m, **p):
        s.n += 1; d = json.dumps(dict(id=s.n, method=m, params=p)).encode(); k = os.urandom(4); h = bytes([129]) + (bytes([128 | len(d)]) if len(d) < 126 else bytes([254]) + struct.pack('>H', len(d)) if len(d) < 65536 else bytes([255]) + struct.pack('>Q', len(d)))
        s.s.sendall(h + k + bytes(c ^ k[i & 3] for i, c in enumerate(d)))
        while True:
            r = s.recv()
            if r.get('id') == s.n: assert 'error' not in r, (m, r); return r['result']
            if r.get('method') == 'Runtime.exceptionThrown': s.log.append(r['params']['exceptionDetails'].get('exception', {}).get('description', '?')[:300])
            if r.get('method') == 'Log.entryAdded' and r['params']['entry']['level'] == 'error': s.log.append(r['params']['entry']['text'][:200] + ' ' + r['params']['entry'].get('url', ''))
    def js(s, code):
        r = s.cdp('Runtime.evaluate', expression=code, awaitPromise=True, returnByValue=True, userGesture=True); assert 'exceptionDetails' not in r, r['exceptionDetails']; return r['result'].get('value')
    def until(s, code, t=8):
        end = time.time() + t
        while time.time() < end:
            try:
                if s.js(code): return True
            except AssertionError: pass
            time.sleep(.05)
        return False
    def go(s, url=URL): s.cdp('Page.navigate', url=url); return s.until("document.readyState === 'complete' && document.querySelector('#fight')?.children.length > 0")
    def click(s, sel): return s.js(f"(() => {{ const b = document.querySelector({json.dumps(sel)}); if (!b || b.disabled) return false; b.click(); return true; }})()")
    def shot(s, name, w=390, h=844, full=False):
        if not SHOTS: return
        s.cdp('Emulation.setDeviceMetricsOverride', width=w, height=h, deviceScaleFactor=1, mobile=w < 700); time.sleep(.25); r = s.cdp('Page.captureScreenshot', format='png', captureBeyondViewport=full); (SHOTS / f'{name}.png').write_bytes(base64.b64decode(r['data']))
text = "document.querySelector('#fight').textContent"
FILL = """(() => { const f = document.querySelector('#create'), v = %s; for (const k in v) f[k].value = v[k]; f.dispatchEvent(new Event('input', { bubbles: true })); f.requestSubmit(); return true; })()"""
srv = serve(); c = None
try:
    c = Chrome(); ok(c.go() and 'Create your character' in c.js(text), 'The app opens from a sub-folder, as on GitHub Pages')
    ok(c.until("navigator.serviceWorker.controller !== null && caches.keys().then((k) => k.length === 1)"), 'It keeps an offline copy'); ok('Home Screen' not in c.js(text), 'No iPhone notice on a PC')
    c.shot('1-create'); c.js("document.querySelector('[data-act=new-unit][data-id=kg]').click()"); c.js(FILL % json.dumps(dict(name='Hero', squat='120', bench='90', bench_r='3', deadlift='160', press='55')))
    ok(c.until(text + ".includes('Start workout')") and 'kg' in c.js(text), 'A character in kilograms: ' + c.js("document.querySelector('#fight .box p').textContent")); st = c.js("import('./store.js').then((m) => m.get('state'))"); ok([st['tm'][k] for k in ('squat', 'bench', 'deadlift', 'press')] == [110, 90, 145, 50] and st['settings']['bench'] and st['settings']['pullBar'] and st['settings']['unit'] == 'kg', f"The numbers typed are the ones saved: {st['tm']}")
    # --- offline ---
    srv.shutdown(); srv.server_close(); ok(c.go() and 'Start workout' in c.js(text), 'With the server off, the page opens and the character is there')
    c.click('[data-act=start]'); ok(c.until(text + ".includes('Warm-up')"), 'Offline: a workout starts'); c.shot('2-warmup'); c.click('[data-act=warm-skip]'); c.until("!!document.querySelector('[data-act=done]')")
    for i in range(3): c.until(f"document.querySelectorAll('.pip.done').length === {i}"); c.click('[data-act=done]')
    ok(c.until("document.querySelectorAll('.pip.done').length === 3"), 'Offline: three sets are logged'); time.sleep(.3); c.shot('3-set'); c.go(); ok(c.js("document.querySelectorAll('.pip.done').length") == 3, 'Offline: they are still there after a reload')
    ok(c.js("fetch('nothing-here.txt').then(() => false, () => true)"), 'The server really was off')
    # --- a new version ---
    srv = serve(); old = c.js('caches.keys()'); p = SITE / 'app.js'; p.write_text(p.read_text(encoding='utf-8') + '\nwindow.newer = true;\n', encoding='utf-8'); p = SITE / 'sw.js'; p.write_text(p.read_text(encoding='utf-8').replace('const VERSION = "', 'const VERSION = "x'), encoding='utf-8')
    c.js("window.before = true"); t0 = time.time(); c.js("navigator.serviceWorker.getRegistration().then((r) => r.update())")
    ok(c.until(f"caches.keys().then((k) => k.length === 1 && k[0] !== '{old[0]}')", 45), f'An update downloads in the background and replaces the old copy ({time.time() - t0:.1f} s)')
    ok(c.js('window.before === true && !window.newer') and c.js("document.querySelectorAll('.pip.done').length") == 3, 'The open page is not reloaded or disturbed'); c.click('[data-act=done]'); ok(c.until("document.querySelectorAll('.pip.done').length === 4"), 'and still logs sets'); c.click('[data-act=undo]'); c.until("document.querySelectorAll('.pip.done').length === 3")
    c.go(); ok(c.until('window.newer === true', 3) and c.until("document.querySelectorAll('.pip.done').length === 3"), 'The next visit is the new version, with the workout still there')
    if os.environ.get('PART') == 'update': raise SystemExit(bad > 0)
    # --- backup file ---
    c.cdp('Browser.setDownloadBehavior', behavior='allow', downloadPath=str(TMP)); c.click('[data-act=tab][data-id=more]'); c.until("!!document.querySelector('[data-act=more-tab][data-id=settings]')"); c.click('[data-act=more-tab][data-id=settings]'); c.shot('4-settings', full=True); c.click('[data-act=backup]')
    end = time.time() + 5; f = []
    while not f and time.time() < end: f = list(TMP.glob('ironquest-*.json')); time.sleep(.1)
    ok(len(f) == 1 and json.loads(f[0].read_text(encoding='utf-8'))['save'][0]['state']['name'] == 'Hero', f'A backup file is saved: {f and f[0].name}'); ok(c.until("document.querySelector('#panel').textContent.includes('Last backup:')"), 'Settings shows when')
    c.click('[data-act=erase]'); c.until("document.querySelector('#dlg').open"); c.shot('5-erase'); c.click('#dlg button[value="1"]'); ok(c.until(text + ".includes('Create your character')"), 'Start over goes back to the beginning')
    def restore(path): n = c.cdp('Runtime.evaluate', expression="document.querySelector('#file')")['result']['objectId']; c.cdp('DOM.setFileInputFiles', files=[str(path)], objectId=n)
    restore(f[0]); ok(c.until("document.querySelector('#dlg').open && document.querySelector('#dlg').textContent.includes('Hero')"), 'Restore says whose save it is and asks first'); c.shot('6-restore'); c.click('#dlg button[value="1"]'); ok(c.until("document.querySelectorAll('.pip.done').length === 3"), 'The workout comes back, sets included')
    (TMP / 'bad.json').write_text('{"app":"IronQuest"}'); restore(TMP / 'bad.json'); ok(c.until("document.querySelector('#toast').textContent.includes('damaged')") and c.js("document.querySelectorAll('.pip.done').length") == 3, 'A damaged file is refused and nothing changes')
    # --- swapping a quest, a new week, units, records ---
    def yes(): ok_ = c.until("document.querySelector('#dlg').open"); c.click('#dlg button[value="1"]'); return ok_ and c.until("!document.querySelector('#dlg').open")
    state = lambda: c.js("import('./store.js').then((m) => m.get('state'))"); want = c.js("import('./store.js').then((m) => m.get('state')).then((s) => s.swaps[0][0])")
    c.click('[data-act=reroll][data-i="0"]'); c.until("document.querySelector('#dlg').open"); c.shot('9-swap'); c.click(f'#dlg button[value={want["move"]}]'); ok(c.until(f"import('./store.js').then((m) => m.get('state')).then((s) => s.session.quests[0].move === '{want['move']}')"), f'A quest is swapped for the one picked: {want["name"]}')
    n = len([x for x in state()['session']['sets'] if not x['result']])
    for i in range(n): c.until(f"document.querySelectorAll('.pip.done').length === {3 + i}"); c.click('#fight .paper [data-act=done]')
    ok(c.until("!!document.querySelector('#fight .paper h2') && document.querySelector('#fight .paper h2').textContent === 'Main lifts done'"), 'All 17 sets are clicked through'); c.click('#fight .paper [data-act=focus]'); c.until("!!document.querySelector('[data-act=done]')")
    for i in range(3): c.until(f"document.querySelectorAll('.quest.on .pip.done').length === {i}"); c.click('#fight .paper [data-act=done]')
    ok(c.until("document.querySelector('#fight .paper').textContent.includes('Next time')"), 'A quest is finished: ' + c.js("document.querySelector('#fight .paper p').textContent")); c.click('[data-act=finish]'); c.until("document.querySelector('#dlg').textContent.includes('Workout complete')"); c.shot('10-done'); yes()
    c.click('[data-act=start]'); c.until("!!document.querySelector('[data-act=warm-skip]')"); c.click('[data-act=warm-skip]')
    for i in range(3): c.until(f"document.querySelectorAll('.pip.done').length === {i} && !!document.querySelector('[data-act=done]')"); [c.click('[data-act=reps][data-v="1"]') for _ in range(5)] if i == 2 else None; c.shot('11-top-set') if i == 2 else None; c.click('#fight .paper [data-act=done]')
    c.until("document.querySelectorAll('.pip.done').length === 3"); ok(c.until("document.querySelector('#chat').textContent.includes('105 x 6, about')"), 'A 1+ set with 6 reps is a record, in kg: ' + c.js("[...document.querySelectorAll('#chat div')].find((x) => x.textContent.includes('New record')).textContent"))
    c.click('[data-act=finish]'); yes(); c.until("document.querySelector('#dlg').textContent.includes('Workout complete')"); yes()
    for d in (3, 4, 5): c.until(text + f".includes('day {d} of 5')"); c.click('[data-act=skip-day]'); yes()
    ok(c.until(text + ".includes('Week 1 results')") and '6 reps on the 1+ set: +7.5 kg' in c.js(text), 'The week ends with its results, in kg'); print('   ', c.js(text).replace(chr(10), ' ')[:700]) if bad else None; c.shot('12-week')
    a = state(); c.click('[data-act=tab][data-id=more]'); c.until("!!document.querySelector('[data-act=more-tab]')"); c.click('[data-act=more-tab][data-id=settings]'); c.click('[data-act=unit][data-id=lb]'); yes(); ok(c.until("document.querySelector('#settings').bar.value === '45'"), 'Units switch to pounds'); b = state()
    ok(all(abs(b['tm'][k] - a['tm'][k] / .45359237) <= 2.51 and b['tm'][k] % 5 == 0 for k in a['tm']), f"Training maxes follow: {a['tm']} kg, {b['tm']} lb"); c.click('[data-act=more-tab][data-id=records]'); ok(c.until("document.querySelectorAll('.chart svg').length === 4") and '(lb)' in c.js("document.querySelector('#rec').textContent"), 'Four charts, in pounds'); c.shot('13-records', full=True); c.shot('14-wide', 1280, 860)
    fits = [(w, c.js('document.documentElement.scrollWidth <= innerWidth')) for w in (320, 390, 768, 1280) if c.cdp('Emulation.setDeviceMetricsOverride', width=w, height=800, deviceScaleFactor=1, mobile=w < 700) is not None]; ok(all(f for _, f in fits), f'Nothing runs off the side at {[w for w, _ in fits]} pixels wide')
    c.click('[data-act=tab][data-id=fight]'); c.click('[data-act=start]'); c.until("!!document.querySelector('[data-act=finish]')")
    ok(not c.js("document.querySelector('#dlg').open"), 'No dialog is left open'); errs = [x for x in c.log if 'nothing-here' not in x and 'sw.js' not in x and 'ERR_CONNECTION_REFUSED' not in x]; ok(not errs, 'No errors in the console' + (f': {errs[:4]}' if errs else ''))
    # --- iPhone ---
    c.cdp('Emulation.setUserAgentOverride', userAgent='Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1', platform='iPhone'); c.click('[data-act=finish]'); c.until("document.querySelector('#dlg').open"); c.click('#dlg button[value="1"]'); time.sleep(.5); c.click('#dlg button[value="1"]'); c.go()
    ok('Move to your Home Screen' in c.js(text), 'On an iPhone with a character: how to move it to the Home Screen'); c.shot('7-iphone-home'); c.js("indexedDB.databases().then((l) => Promise.all(l.map((d) => new Promise((ok) => { const r = indexedDB.deleteDatabase(d.name); r.onsuccess = r.onerror = ok; }))))"); c.go(); ok('First, add this to your Home Screen' in c.js(text), 'On an iPhone without one: Home Screen first'); c.shot('8-iphone-new')
finally:
    if c: c.p.kill(); c.p.wait()
    time.sleep(.5); shutil.rmtree(TMP, ignore_errors=True)
print('ALL PASSED' if not bad else f'{bad} FAILED'); sys.exit(bad > 0)
