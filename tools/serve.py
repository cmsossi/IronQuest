"""Local copy for this computer only: http://127.0.0.1:8110/docs/ (the tests are under /tests/). Add --open to open it in your browser."""
import functools, http.server, pathlib, runpy, socket, sys, webbrowser
URL = 'http://127.0.0.1:8110/docs/'; root = pathlib.Path(__file__).resolve().parent.parent
def running():
    with socket.socket() as s: s.settimeout(.5); return s.connect_ex(('127.0.0.1', 8110)) == 0
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.ttf': 'font/ttf'}
    def end_headers(self): self.send_header('Cache-Control', 'no-cache'); super().end_headers()
    def do_GET(self):
        if self.path == '/': self.send_response(302); self.send_header('Location', '/docs/'); self.end_headers(); return
        super().do_GET()
    def log_message(self, *a): pass
if running(): print('Already running:', URL); '--open' in sys.argv and webbrowser.open(URL); sys.exit()
runpy.run_path(str(root / 'tools/stamp.py')); s = http.server.ThreadingHTTPServer(('127.0.0.1', 8110), functools.partial(H, directory=str(root)))
print('IronQuest is at', URL, ' Close this window to stop it.', flush=True)
if '--open' in sys.argv: webbrowser.open(URL)
s.serve_forever()
