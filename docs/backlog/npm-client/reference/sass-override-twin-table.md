# `sass` beside `sass-embedded`: forms, npm 11.21.3 against rifty

Printed by `sass-override-twin-table.mjs` from `sass-override-twin-probe.out` (main) and
`sass-override-twin-probe-prototype.out`; do not edit. Every row: rifty COI = no-COI (the script fails otherwise).

## Counts

Rules for `sass`, no alias:
- some `npm ci` refuses the other's lock: 9 of 12
- the host's `npm ci` refuses rifty's lock: 6 of 12
- rifty's `npm ci` refuses npm's lock: 7 of 12
- rifty's `npm install` over npm's lock drops npm's `sass` entries and ends 0: 6 of 12

The alias `sass` → `npm:sass-embedded@…` beside `sass-embedded` (the control row is not counted):
- rifty's fresh `npm install` fails: 2 of 6
- rifty's `npm install` over npm's lock fails: 6 of 6
- rifty's `npm ci` on npm's lock fails: 6 of 6

## Main

| form | package.json | npm's lock | rifty: fresh install | host `npm ci` on rifty's lock | rifty: install over npm's lock | rifty: `npm ci` on npm's lock |
| --- | --- | --- | --- | --- | --- | --- |
| F0 no overrides | `{"dependencies":{"sass-embedded":"1.100.0"}}` | sass=1.100.0 | ok | ok | ok, npm's sass entries kept | ok |
| F0b no overrides, sass 1.99.0 in deps | `{"dependencies":{"sass-embedded":"1.100.0","sass":"1.99.0"}}` | sass=1.99.0 sass-embedded-all-unknown/sass=1.100.0 sass-embedded-unknown-all/sass=1.100.0 | ok | ok | ok, npm's sass entries kept | ok |
| F1 nested pin | `{"dependencies":{"sass-embedded":"1.100.0"},"overrides":{"sass-embedded":{"sass":"1.99.0"}}}` | sass=1.99.0 | ok | exit 1 (Missing: sass@1.99.0 from lock file) | ok, npm's sass entries dropped | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) |
| F2 top-level pin | `{"dependencies":{"sass-embedded":"1.100.0"},"overrides":{"sass":"1.99.0"}}` | sass=1.99.0 | ok | exit 1 (Missing: sass@1.99.0 from lock file) | ok, npm's sass entries dropped | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) |
| F3 pin under another parent | `{"dependencies":{"sass-embedded":"1.100.0","other-parent":"1.0.0"},"overrides":{"other-parent":{"sass":"1.99.0"}}}` | sass=1.99.0 sass-embedded-all-unknown/sass=1.100.0 sass-embedded-unknown-all/sass=1.100.0 | ok | ok | ok, npm's sass entries kept | ok |
| F4 nested pin + sass 1.99.0 in deps | `{"dependencies":{"sass-embedded":"1.100.0","sass":"1.99.0"},"overrides":{"sass-embedded":{"sass":"1.99.0"}}}` | sass=1.99.0 | ok | ok | ok, npm's sass entries kept | exit 1 (EUSAGE: Missing: sass@1.100.0 from lock file) |
| F5 nested pin + sass ^1.90.0 in deps | `{"dependencies":{"sass-embedded":"1.100.0","sass":"^1.90.0"},"overrides":{"sass-embedded":{"sass":"1.99.0"}}}` | sass=1.100.0 sass-embedded-all-unknown/sass=1.99.0 sass-embedded-unknown-all/sass=1.99.0 | ok | exit 1 (Missing: sass@1.99.0 from lock file) | ok, npm's sass entries dropped | ok |
| F6 $sass + sass 1.99.0 in deps | `{"dependencies":{"sass-embedded":"1.100.0","sass":"1.99.0"},"overrides":{"sass":"$sass"}}` | sass=1.99.0 | ok | ok | ok, npm's sass entries kept | exit 1 (EUSAGE: Missing: sass@1.100.0 from lock file) |
| F7 nested $sass + sass 1.99.0 in deps | `{"dependencies":{"sass-embedded":"1.100.0","sass":"1.99.0"},"overrides":{"sass-embedded":{"sass":"$sass"}}}` | sass=1.99.0 | ok | ok | ok, npm's sass entries kept | exit 1 (EUSAGE: Missing: sass@1.100.0 from lock file) |
| F8 intermediate key | `{"dependencies":{"sass-embedded":"1.100.0"},"overrides":{"sass-embedded":{"sass-embedded-all-unknown":{"sass":"1.99.0"},"sass-embedded-unknown-all":{"sass":"1.99.0"}}}}` | sass=1.99.0 | ok | ok | ok, npm's sass entries kept | ok |
| F8b top-level pin + intermediate key | `{"dependencies":{"sass-embedded":"1.100.0"},"overrides":{"sass":"1.99.0","sass-embedded":{"sass-embedded-all-unknown":{"sass":"1.99.0"},"sass-embedded-unknown-all":{"sass":"1.99.0"}}}}` | sass=1.99.0 | ok | ok | ok, npm's sass entries kept | ok |
| F9 nested pin, sass-embedded through a dependency | `{"dependencies":{"asks-sass-embedded":"1.0.0"},"overrides":{"sass-embedded":{"sass":"1.99.0"}}}` | sass=1.99.0 | ok | exit 1 (Missing: sass@1.99.0 from lock file) | ok, npm's sass entries dropped | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) |
| F10 nested pin under sass-embedded@1.100.0 | `{"dependencies":{"sass-embedded":"1.100.0"},"overrides":{"sass-embedded@1.100.0":{"sass":"1.99.0"}}}` | sass=1.99.0 | ok | exit 1 (Missing: sass@1.99.0 from lock file) | ok, npm's sass entries dropped | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) |
| F11 nested pin + another sass consumer | `{"dependencies":{"sass-embedded":"1.100.0","other-parent":"1.0.0"},"overrides":{"sass-embedded":{"sass":"1.99.0"}}}` | sass=1.100.0 sass-embedded-all-unknown/sass=1.99.0 sass-embedded-unknown-all/sass=1.99.0 | ok | exit 1 (Missing: sass@1.99.0 from lock file) | ok, npm's sass entries dropped | ok |
| F12 alias sass → sass-embedded, devDependencies | `{"devDependencies":{"sass-embedded":"1.100.0"},"overrides":{"sass":"npm:sass-embedded@1.100.0"}}` | sass=sass-embedded@1.100.0 | ok | ok | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) |
| F12b alias sass → sass-embedded, dependencies | `{"dependencies":{"sass-embedded":"1.100.0"},"overrides":{"sass":"npm:sass-embedded@1.100.0"}}` | sass=sass-embedded@1.100.0 | ok | ok | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) |
| F12c alias under the intermediate keys | `{"devDependencies":{"sass-embedded":"1.100.0"},"overrides":{"sass-embedded":{"sass-embedded-all-unknown":{"sass":"npm:sass-embedded@1.100.0"},"sass-embedded-unknown-all":{"sass":"npm:sass-embedded@1.100.0"}}}}` | sass=sass-embedded@1.100.0 | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | - | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) |
| F12d no overrides: alias in dependencies beside sass-embedded | `{"dependencies":{"sass-embedded":"1.100.0","sass":"npm:sass-embedded@1.100.0"}}` | sass=sass-embedded@1.100.0 | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | - | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) |
| F12e no overrides: alias in dependencies alone (control: no sass-embedded beside) | `{"dependencies":{"sass":"npm:sass-embedded@1.100.0"}}` | sass=sass-embedded@1.100.0 | ok | ok | ok, npm's sass entries kept | ok |
| W1 opensubsonic/opensubsonic.github.io@916f080486: alias, devDependencies, sass-embedded 1.106.1 | `{"devDependencies":{"sass-embedded":"1.106.1"},"overrides":{"sass":"npm:sass-embedded@1.106.1"}}` | sass=sass-embedded@1.106.1 | ok | ok | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) |
| W2 Interlisp/Interlisp.github.io@b7bafd6bb5: alias, devDependencies, sass-embedded 1.105.0 | `{"devDependencies":{"sass-embedded":"1.105.0"},"overrides":{"sass":"npm:sass-embedded@1.105.0"}}` | sass=sass-embedded@1.105.0 | ok | ok | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) |

## What `require('sass')` finds, and rifty's fresh lock against npm's (COI; integrity / resolved aside)

| form | npm | rifty | lock entries that differ |
| --- | --- | --- | --- |
| F0 | MODULE_NOT_FOUND | sass@1.100.0 | chokidar (optional); sass (optional); sass-embedded (riftyShadowRecipe); source-map-js (optional) |
| F0b | sass@1.99.0 | sass@1.99.0 | sass-embedded (riftyShadowRecipe); +sass-embedded/sass |
| F1 | MODULE_NOT_FOUND | sass@1.100.0 | chokidar (optional); sass (version, optional); sass-embedded (riftyShadowRecipe); source-map-js (optional) |
| F2 | MODULE_NOT_FOUND | sass@1.100.0 | chokidar (optional); sass (version, optional); sass-embedded (riftyShadowRecipe); source-map-js (optional) |
| F3 | sass@1.99.0 | sass@1.99.0 | sass-embedded (riftyShadowRecipe); +sass-embedded/sass |
| F4 | sass@1.99.0 | sass@1.99.0 | sass-embedded (riftyShadowRecipe); +sass-embedded-all-unknown/sass; +sass-embedded-unknown-all/sass; +sass-embedded/sass |
| F5 | sass@1.100.0 | sass@1.100.0 | sass-embedded (riftyShadowRecipe); -sass-embedded-all-unknown/sass; -sass-embedded-unknown-all/sass |
| F6 | sass@1.99.0 | sass@1.99.0 | sass-embedded (riftyShadowRecipe); +sass-embedded-all-unknown/sass; +sass-embedded-unknown-all/sass; +sass-embedded/sass |
| F7 | sass@1.99.0 | sass@1.99.0 | sass-embedded (riftyShadowRecipe); +sass-embedded-all-unknown/sass; +sass-embedded-unknown-all/sass; +sass-embedded/sass |
| F8 | MODULE_NOT_FOUND | MODULE_NOT_FOUND | chokidar (optional); sass-embedded (riftyShadowRecipe); source-map-js (optional); +sass-embedded/sass |
| F8b | MODULE_NOT_FOUND | MODULE_NOT_FOUND | chokidar (optional); sass-embedded (riftyShadowRecipe); source-map-js (optional); +sass-embedded/sass |
| F9 | MODULE_NOT_FOUND | sass@1.100.0 | chokidar (optional); sass (version, optional); sass-embedded (riftyShadowRecipe); source-map-js (optional) |
| F10 | MODULE_NOT_FOUND | sass@1.100.0 | chokidar (optional); sass (version, optional); sass-embedded (riftyShadowRecipe); source-map-js (optional) |
| F11 | sass@1.100.0 | sass@1.100.0 | sass-embedded (riftyShadowRecipe); -sass-embedded-all-unknown/sass; -sass-embedded-unknown-all/sass |
| F12 | MODULE_NOT_FOUND | sass@1.100.0 | sass (name, optional, dependencies, optionalDependencies); sass-embedded (riftyShadowRecipe); +@parcel/watcher; +chokidar; +source-map-js |
| F12b | MODULE_NOT_FOUND | sass@1.100.0 | sass (name, optional, dependencies, optionalDependencies); sass-embedded (riftyShadowRecipe); +@parcel/watcher; +chokidar; +source-map-js |
| F12c | MODULE_NOT_FOUND | MODULE_NOT_FOUND | - |
| F12d | sass-embedded@1.100.0 | MODULE_NOT_FOUND | - |
| F12e | sass-embedded@1.100.0 | sass-embedded@1.100.0 | nothing |
| W1 | MODULE_NOT_FOUND | sass@1.106.1 | sass (name, optional, dependencies, optionalDependencies); sass-embedded (riftyShadowRecipe); +@parcel/watcher; +chokidar; +source-map-js |
| W2 | MODULE_NOT_FOUND | sass@1.105.0 | sass (name, optional, dependencies, optionalDependencies); sass-embedded (riftyShadowRecipe); +@parcel/watcher; +chokidar; +source-map-js |

## With the prototype

| form | fresh install | host `npm ci` on rifty's lock | install over npm's lock | `npm ci` on npm's lock | `require`: npm / rifty |
| --- | --- | --- | --- | --- | --- |
| F0 | ok | ok | ok, npm's sass entries kept | ok | MODULE_NOT_FOUND / sass@1.100.0 |
| F0b | ok | ok | ok, npm's sass entries kept | ok | sass@1.99.0 / sass@1.99.0 |
| F1 | ok | ok | ok, npm's sass entries kept | ok | MODULE_NOT_FOUND / MODULE_NOT_FOUND |
| F2 | ok | ok | ok, npm's sass entries kept | ok | MODULE_NOT_FOUND / MODULE_NOT_FOUND |
| F3 | ok | ok | ok, npm's sass entries kept | ok | sass@1.99.0 / sass@1.99.0 |
| F4 | ok | ok | ok, npm's sass entries kept | ok | sass@1.99.0 / sass@1.99.0 |
| F5 | ok | ok | ok, npm's sass entries kept | ok | sass@1.100.0 / sass@1.100.0 |
| F6 | ok | ok | ok, npm's sass entries kept | ok | sass@1.99.0 / sass@1.99.0 |
| F7 | ok | ok | ok, npm's sass entries kept | ok | sass@1.99.0 / sass@1.99.0 |
| F8 | ok | ok | ok, npm's sass entries kept | ok | MODULE_NOT_FOUND / MODULE_NOT_FOUND |
| F8b | ok | ok | ok, npm's sass entries kept | ok | MODULE_NOT_FOUND / MODULE_NOT_FOUND |
| F9 | ok | ok | ok, npm's sass entries kept | ok | MODULE_NOT_FOUND / MODULE_NOT_FOUND |
| F10 | ok | ok | ok, npm's sass entries kept | ok | MODULE_NOT_FOUND / MODULE_NOT_FOUND |
| F11 | ok | ok | ok, npm's sass entries kept | ok | sass@1.100.0 / sass@1.100.0 |
| F12 | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | - | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | MODULE_NOT_FOUND / MODULE_NOT_FOUND |
| F12b | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | - | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | MODULE_NOT_FOUND / MODULE_NOT_FOUND |
| F12c | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | - | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | MODULE_NOT_FOUND / MODULE_NOT_FOUND |
| F12d | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | - | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | sass-embedded@1.100.0 / MODULE_NOT_FOUND |
| F12e | ok | ok | ok, npm's sass entries kept | ok | sass-embedded@1.100.0 / sass-embedded@1.100.0 |
| W1 | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | - | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | MODULE_NOT_FOUND / MODULE_NOT_FOUND |
| W2 | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | - | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | exit 1 (npm: install failed: shadow substitution acquisition coordinates drifted) | MODULE_NOT_FOUND / MODULE_NOT_FOUND |
