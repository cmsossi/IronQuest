# IronQuest

The nSuns 5-day barbell program as a role-playing game. Every set you finish hits a monster, your lifts level up from 1 to 99, and quests add accessory work for the day's muscles.

It runs entirely in the browser. There is no server, no account and no tracking: each person's save stays in their own browser, and they can back it up to a file.

## Try it on your computer

Double-click `try-it.cmd` (Windows, needs Python), or run `python tools/serve.py` and open http://127.0.0.1:8110/docs/.

## Publish it with GitHub Pages

1. Run `python tools/stamp.py`. It gives this version a number, so installed copies notice the update. Do this before every upload.
2. Put this folder in a public GitHub repository.
3. In the repository, open Settings, then Pages. Choose "Deploy from a branch", your main branch, and the `/docs` folder.

## What is where

| Path | What it is |
|---|---|
| `docs/` | The whole app. Only this folder is served. |
| `docs/content.js` | Program table, quest movements, monsters, bosses, items |
| `docs/engine.js` | All the rules, and pounds/kilograms |
| `docs/store.js` | Saving in the browser (IndexedDB), undo, history |
| `docs/backup.js` | Checks a backup file before it is restored |
| `docs/app.js`, `sprites.js`, `style.css` | Screens and pixel art |
| `docs/sw.js` | Keeps an offline copy |
| `tests/` | See below |

## Tests

With `tools/serve.py` running:

- http://127.0.0.1:8110/tests/rules.html: rules, kilograms, equipment, unit switching, damaged backups, and two years of simulated training.
- http://127.0.0.1:8110/tests/parity.html: replays 9,276 recorded actions from the original server version and compares every answer. If you change a rule on purpose, this one will fail.
- `python tests/chrome.py`: drives a separate, throwaway Chrome through offline use, updates, backup files and a full week.

## Credits

The set table is the nSuns 5-day linear progression program, from the author's spreadsheet linked on thefitness.wiki.
