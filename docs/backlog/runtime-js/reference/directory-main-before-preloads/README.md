# A directory main Node refuses before the `--import` modules: Node, main, the repair not merged

Node v24.16.0, main `92dbdeac68`, the repair `1a90ff6ba4`, 2027-01-01. Rows picked by hand, not a full list. Compared: exit,
stdout, the error, its code and paths, `DEP0128`.

```sh
umask 022
D=docs/backlog/runtime-js/reference/directory-main-before-preloads
node_modules/.bin/tsx $D/probe.mts <tree> <group> <tree name>.json   # <tree>: a checkout with its packages installed
node $D/compare.mjs main.json 1a90ff6ba4.json
node_modules/.bin/tsx $D/launcher.mts <tree> broken                  # or: gone, ok; then a project directory, `wrap`
```

| group, output | rows | as Node: main | as Node: `1a90ff6ba4` | better than main | worse |
| --- | --- | --- | --- | --- | --- |
| `missing`: `main` names no file | 14 | 2 | 2 | 0 | 0 |
| `beside`: `package.json` a directory, `exports` with `{"a" 1}` | 4 | 0 | 0 | 0 | 0 |
| `replaced`: a `-r` module replaces a member of `Module` or `SyntaxError` | 45 | 28 | 32 | 15 | 11 |
| `uncalled`: a `Module.runMain` that calls nothing | 5 | 4 | 0 | 0 | 4 |

`run-main.txt`: the 48 rows of `../replaced-run-main-under-import/probe.mts` on main, `130b4626f5` and `1a90ff6ba4`.
