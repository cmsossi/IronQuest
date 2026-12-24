"""Run before publishing: gives docs/sw.js a version made from the files' contents, so installed copies notice an update."""
import hashlib, pathlib, re
docs = pathlib.Path(__file__).resolve().parent.parent / 'docs'; sw = docs / 'sw.js'; t = sw.read_text(encoding='utf-8')
files = [f for f in re.findall(r'"([^"]+)"', re.search(r'FILES = \[(.*?)\]', t)[1]) if f != './']
have = {p.name for p in docs.iterdir() if p.name not in ('sw.js', '.nojekyll')}
assert set(files) == have, f'sw.js FILES does not match the folder: {set(files) ^ have}'
v = hashlib.sha256(b''.join((docs / f).read_bytes() for f in files) + re.sub(r'VERSION = "[^"]*"', '', t).encode()).hexdigest()[:10]
new = re.sub(r'VERSION = "[^"]*"', f'VERSION = "{v}"', t)
if new != t: sw.write_text(new, encoding='utf-8', newline='\n')
print('version', v, '' if new != t else '(unchanged)')
