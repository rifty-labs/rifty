# The alias `sass` → `npm:sass-embedded@…`, npm 11.21.3 against rifty (COI = no-COI, checked)

npm itself: install and `npm ci` ok in every form. "-": no rifty lock to run it on. F0–F11 (rules for `sass`, no alias): the forms of sass-override-twin-table.md, here as controls.

## fresh: npm install

| form | alias in | sass-embedded beside | main | (a) | (b) | D16 | D16+(a) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F0 | control: no alias, no rules | yes | ok | ok | ok | ok | ok |
| F0b | control, no alias: sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F1 | control, no alias: nested pin | yes | ok | ok | ok | ok | ok |
| F2 | control, no alias: top-level pin | yes | ok | ok | ok | ok | ok |
| F3 | control, no alias: pin under another parent | yes | ok | ok | ok | ok | ok |
| F4 | control, no alias: nested pin + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F5 | control, no alias: nested pin + sass ^1.90.0 in deps | yes | ok | ok | ok | ok | ok |
| F6 | control, no alias: $sass + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F7 | control, no alias: nested $sass + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F8 | control, no alias: intermediate key | yes | ok | ok | ok | ok | ok |
| F8b | control, no alias: top-level pin + intermediate key | yes | ok | ok | ok | ok | ok |
| F9 | control, no alias: nested pin, sass-embedded through a dependency | yes | ok | ok | ok | ok | ok |
| F10 | control, no alias: nested pin under sass-embedded@1.100.0 | yes | ok | ok | ok | ok | ok |
| F11 | control, no alias: nested pin + another sass consumer | yes | ok | ok | ok | ok | ok |
| F12 | overrides | yes (devDependencies) | ok | ok | ok | exit 1 (TypeError drifted) | ok |
| F12b | overrides | yes (dependencies) | ok | ok | ok | exit 1 (TypeError drifted) | ok |
| W1 | overrides (opensubsonic) | yes | ok | ok | ok | exit 1 (TypeError drifted) | ok |
| W2 | overrides (Interlisp) | yes | ok | ok | ok | exit 1 (TypeError drifted) | ok |
| F12f | overrides | no (a dependency asks for sass) | ok | ok | ok | ok | ok |
| F12d | dependencies | yes | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| F12e | dependencies | no | ok | ok | ok | ok | ok |
| F12g | dependencies | no (a dependency asks for sass-embedded) | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| F12c | under the fallback packages | yes | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |

## fresh → repeated npm install

| form | alias in | sass-embedded beside | main | (a) | (b) | D16 | D16+(a) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F0 | control: no alias, no rules | yes | ok | ok | ok | ok | ok |
| F0b | control, no alias: sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F1 | control, no alias: nested pin | yes | ok | ok | ok | ok | ok |
| F2 | control, no alias: top-level pin | yes | ok | ok | ok | ok | ok |
| F3 | control, no alias: pin under another parent | yes | ok | ok | ok | ok | ok |
| F4 | control, no alias: nested pin + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F5 | control, no alias: nested pin + sass ^1.90.0 in deps | yes | ok | ok | ok | ok | ok |
| F6 | control, no alias: $sass + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F7 | control, no alias: nested $sass + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F8 | control, no alias: intermediate key | yes | ok | ok | ok | ok | ok |
| F8b | control, no alias: top-level pin + intermediate key | yes | ok | ok | ok | ok | ok |
| F9 | control, no alias: nested pin, sass-embedded through a dependency | yes | ok | ok | ok | ok | ok |
| F10 | control, no alias: nested pin under sass-embedded@1.100.0 | yes | ok | ok | ok | ok | ok |
| F11 | control, no alias: nested pin + another sass consumer | yes | ok | ok | ok | ok | ok |
| F12 | overrides | yes (devDependencies) | ok | ok | ok | - | ok |
| F12b | overrides | yes (dependencies) | ok | ok | ok | - | ok |
| W1 | overrides (opensubsonic) | yes | ok | ok | ok | - | ok |
| W2 | overrides (Interlisp) | yes | ok | ok | ok | - | ok |
| F12f | overrides | no (a dependency asks for sass) | ok | ok | ok | ok | ok |
| F12d | dependencies | yes | - | ok | - | - | ok |
| F12e | dependencies | no | ok | ok | ok | ok | ok |
| F12g | dependencies | no (a dependency asks for sass-embedded) | - | ok | - | - | ok |
| F12c | under the fallback packages | yes | - | ok | - | - | ok |

## npm ci on rifty's lock

| form | alias in | sass-embedded beside | main | (a) | (b) | D16 | D16+(a) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F0 | control: no alias, no rules | yes | ok | ok | ok | ok | ok |
| F0b | control, no alias: sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F1 | control, no alias: nested pin | yes | ok | ok | ok | ok | ok |
| F2 | control, no alias: top-level pin | yes | ok | ok | ok | ok | ok |
| F3 | control, no alias: pin under another parent | yes | ok | ok | ok | ok | ok |
| F4 | control, no alias: nested pin + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F5 | control, no alias: nested pin + sass ^1.90.0 in deps | yes | ok | ok | ok | ok | ok |
| F6 | control, no alias: $sass + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F7 | control, no alias: nested $sass + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F8 | control, no alias: intermediate key | yes | ok | ok | ok | ok | ok |
| F8b | control, no alias: top-level pin + intermediate key | yes | ok | ok | ok | ok | ok |
| F9 | control, no alias: nested pin, sass-embedded through a dependency | yes | ok | ok | ok | ok | ok |
| F10 | control, no alias: nested pin under sass-embedded@1.100.0 | yes | ok | ok | ok | ok | ok |
| F11 | control, no alias: nested pin + another sass consumer | yes | ok | ok | ok | ok | ok |
| F12 | overrides | yes (devDependencies) | ok | ok | ok | - | ok |
| F12b | overrides | yes (dependencies) | ok | ok | ok | - | ok |
| W1 | overrides (opensubsonic) | yes | ok | ok | ok | - | ok |
| W2 | overrides (Interlisp) | yes | ok | ok | ok | - | ok |
| F12f | overrides | no (a dependency asks for sass) | ok | ok | ok | ok | ok |
| F12d | dependencies | yes | - | ok | - | - | ok |
| F12e | dependencies | no | ok | ok | ok | ok | ok |
| F12g | dependencies | no (a dependency asks for sass-embedded) | - | ok | - | - | ok |
| F12c | under the fallback packages | yes | - | ok | - | - | ok |

## host npm ci on rifty's lock

| form | alias in | sass-embedded beside | main | (a) | (b) | D16 | D16+(a) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F0 | control: no alias, no rules | yes | ok | ok | ok | ok | ok |
| F0b | control, no alias: sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F1 | control, no alias: nested pin | yes | exit 1 (Missing: sass@1.99.0 from lock file) | exit 1 (Missing: sass@1.99.0 from lock file) | exit 1 (Missing: sass@1.99.0 from lock file) | ok | ok |
| F2 | control, no alias: top-level pin | yes | exit 1 (Missing: sass@1.99.0 from lock file) | exit 1 (Missing: sass@1.99.0 from lock file) | exit 1 (Missing: sass@1.99.0 from lock file) | ok | ok |
| F3 | control, no alias: pin under another parent | yes | ok | ok | ok | ok | ok |
| F4 | control, no alias: nested pin + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F5 | control, no alias: nested pin + sass ^1.90.0 in deps | yes | exit 1 (Missing: sass@1.99.0 from lock file) | exit 1 (Missing: sass@1.99.0 from lock file) | exit 1 (Missing: sass@1.99.0 from lock file) | ok | ok |
| F6 | control, no alias: $sass + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F7 | control, no alias: nested $sass + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F8 | control, no alias: intermediate key | yes | ok | ok | ok | ok | ok |
| F8b | control, no alias: top-level pin + intermediate key | yes | ok | ok | ok | ok | ok |
| F9 | control, no alias: nested pin, sass-embedded through a dependency | yes | exit 1 (Missing: sass@1.99.0 from lock file) | exit 1 (Missing: sass@1.99.0 from lock file) | exit 1 (Missing: sass@1.99.0 from lock file) | ok | ok |
| F10 | control, no alias: nested pin under sass-embedded@1.100.0 | yes | exit 1 (Missing: sass@1.99.0 from lock file) | exit 1 (Missing: sass@1.99.0 from lock file) | exit 1 (Missing: sass@1.99.0 from lock file) | ok | ok |
| F11 | control, no alias: nested pin + another sass consumer | yes | exit 1 (Missing: sass@1.99.0 from lock file) | exit 1 (Missing: sass@1.99.0 from lock file) | exit 1 (Missing: sass@1.99.0 from lock file) | ok | ok |
| F12 | overrides | yes (devDependencies) | ok | ok | ok | - | ok |
| F12b | overrides | yes (dependencies) | ok | ok | ok | - | ok |
| W1 | overrides (opensubsonic) | yes | ok | ok | ok | - | ok |
| W2 | overrides (Interlisp) | yes | ok | ok | ok | - | ok |
| F12f | overrides | no (a dependency asks for sass) | ok | ok | ok | ok | ok |
| F12d | dependencies | yes | - | ok | - | - | ok |
| F12e | dependencies | no | ok | ok | ok | ok | ok |
| F12g | dependencies | no (a dependency asks for sass-embedded) | - | ok | - | - | ok |
| F12c | under the fallback packages | yes | - | ok | - | - | ok |

## npm install over npm's lock

| form | alias in | sass-embedded beside | main | (a) | (b) | D16 | D16+(a) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F0 | control: no alias, no rules | yes | ok | ok | ok | ok | ok |
| F0b | control, no alias: sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F1 | control, no alias: nested pin | yes | ok | ok | ok | ok | ok |
| F2 | control, no alias: top-level pin | yes | ok | ok | ok | ok | ok |
| F3 | control, no alias: pin under another parent | yes | ok | ok | ok | ok | ok |
| F4 | control, no alias: nested pin + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F5 | control, no alias: nested pin + sass ^1.90.0 in deps | yes | ok | ok | ok | ok | ok |
| F6 | control, no alias: $sass + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F7 | control, no alias: nested $sass + sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F8 | control, no alias: intermediate key | yes | ok | ok | ok | ok | ok |
| F8b | control, no alias: top-level pin + intermediate key | yes | ok | ok | ok | ok | ok |
| F9 | control, no alias: nested pin, sass-embedded through a dependency | yes | ok | ok | ok | ok | ok |
| F10 | control, no alias: nested pin under sass-embedded@1.100.0 | yes | ok | ok | ok | ok | ok |
| F11 | control, no alias: nested pin + another sass consumer | yes | ok | ok | ok | ok | ok |
| F12 | overrides | yes (devDependencies) | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| F12b | overrides | yes (dependencies) | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| W1 | overrides (opensubsonic) | yes | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| W2 | overrides (Interlisp) | yes | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| F12f | overrides | no (a dependency asks for sass) | ok | ok | ok | ok | ok |
| F12d | dependencies | yes | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| F12e | dependencies | no | ok | ok | ok | ok | ok |
| F12g | dependencies | no (a dependency asks for sass-embedded) | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| F12c | under the fallback packages | yes | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |

## npm ci on npm's lock

| form | alias in | sass-embedded beside | main | (a) | (b) | D16 | D16+(a) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F0 | control: no alias, no rules | yes | ok | ok | ok | ok | ok |
| F0b | control, no alias: sass 1.99.0 in deps | yes | ok | ok | ok | ok | ok |
| F1 | control, no alias: nested pin | yes | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) | ok | ok |
| F2 | control, no alias: top-level pin | yes | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) | ok | ok |
| F3 | control, no alias: pin under another parent | yes | ok | ok | ok | ok | ok |
| F4 | control, no alias: nested pin + sass 1.99.0 in deps | yes | exit 1 (EUSAGE: Missing: sass@1.100.0 from lock file) | exit 1 (EUSAGE: Missing: sass@1.100.0 from lock file) | exit 1 (EUSAGE: Missing: sass@1.100.0 from lock file) | ok | ok |
| F5 | control, no alias: nested pin + sass ^1.90.0 in deps | yes | ok | ok | ok | ok | ok |
| F6 | control, no alias: $sass + sass 1.99.0 in deps | yes | exit 1 (EUSAGE: Missing: sass@1.100.0 from lock file) | exit 1 (EUSAGE: Missing: sass@1.100.0 from lock file) | exit 1 (EUSAGE: Missing: sass@1.100.0 from lock file) | ok | ok |
| F7 | control, no alias: nested $sass + sass 1.99.0 in deps | yes | exit 1 (EUSAGE: Missing: sass@1.100.0 from lock file) | exit 1 (EUSAGE: Missing: sass@1.100.0 from lock file) | exit 1 (EUSAGE: Missing: sass@1.100.0 from lock file) | ok | ok |
| F8 | control, no alias: intermediate key | yes | ok | ok | ok | ok | ok |
| F8b | control, no alias: top-level pin + intermediate key | yes | ok | ok | ok | ok | ok |
| F9 | control, no alias: nested pin, sass-embedded through a dependency | yes | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) | ok | ok |
| F10 | control, no alias: nested pin under sass-embedded@1.100.0 | yes | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) | exit 1 (EUSAGE: Invalid: lock file's sass@1.99.0 does not satisfy sass@1.100.0) | ok | ok |
| F11 | control, no alias: nested pin + another sass consumer | yes | ok | ok | ok | ok | ok |
| F12 | overrides | yes (devDependencies) | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| F12b | overrides | yes (dependencies) | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| W1 | overrides (opensubsonic) | yes | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| W2 | overrides (Interlisp) | yes | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| F12f | overrides | no (a dependency asks for sass) | ok | ok | ok | ok | ok |
| F12d | dependencies | yes | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| F12e | dependencies | no | ok | ok | ok | ok | ok |
| F12g | dependencies | no (a dependency asks for sass-embedded) | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |
| F12c | under the fallback packages | yes | exit 1 (TypeError drifted) | ok | exit 1 (NIE twin-name-taken) | exit 1 (TypeError drifted) | ok |

## what `require('sass')` finds after a fresh install (package.json read, no code run)

| form | npm | main | (a) | (b) | D16 | D16+(a) |
| --- | --- | --- | --- | --- | --- | --- |
| F0 | MODULE_NOT_FOUND | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 |
| F0b | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 |
| F1 | MODULE_NOT_FOUND | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | MODULE_NOT_FOUND | MODULE_NOT_FOUND |
| F2 | MODULE_NOT_FOUND | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | MODULE_NOT_FOUND | MODULE_NOT_FOUND |
| F3 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 |
| F4 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 |
| F5 | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 |
| F6 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 |
| F7 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 | sass@1.99.0 |
| F8 | MODULE_NOT_FOUND | MODULE_NOT_FOUND | MODULE_NOT_FOUND | MODULE_NOT_FOUND | MODULE_NOT_FOUND | MODULE_NOT_FOUND |
| F8b | MODULE_NOT_FOUND | MODULE_NOT_FOUND | MODULE_NOT_FOUND | MODULE_NOT_FOUND | MODULE_NOT_FOUND | MODULE_NOT_FOUND |
| F9 | MODULE_NOT_FOUND | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | MODULE_NOT_FOUND | MODULE_NOT_FOUND |
| F10 | MODULE_NOT_FOUND | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | MODULE_NOT_FOUND | MODULE_NOT_FOUND |
| F11 | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 |
| F12 | MODULE_NOT_FOUND | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | - | MODULE_NOT_FOUND |
| F12b | MODULE_NOT_FOUND | sass@1.100.0 | sass@1.100.0 | sass@1.100.0 | - | MODULE_NOT_FOUND |
| W1 | MODULE_NOT_FOUND | sass@1.106.1 | sass@1.106.1 | sass@1.106.1 | - | MODULE_NOT_FOUND |
| W2 | MODULE_NOT_FOUND | sass@1.105.0 | sass@1.105.0 | sass@1.105.0 | - | MODULE_NOT_FOUND |
| F12f | sass-embedded@1.100.0 | sass-embedded@1.100.0 | sass-embedded@1.100.0 | sass-embedded@1.100.0 | sass-embedded@1.100.0 | sass-embedded@1.100.0 |
| F12d | sass-embedded@1.100.0 | - | sass-embedded@1.100.0 | - | - | sass-embedded@1.100.0 |
| F12e | sass-embedded@1.100.0 | sass-embedded@1.100.0 | sass-embedded@1.100.0 | sass-embedded@1.100.0 | sass-embedded@1.100.0 | sass-embedded@1.100.0 |
| F12g | sass-embedded@1.100.0 | - | sass-embedded@1.100.0 | - | - | sass-embedded@1.100.0 |
| F12c | MODULE_NOT_FOUND | - | MODULE_NOT_FOUND | - | - | MODULE_NOT_FOUND |

## ok on main, not ok here
- (a): 0 []
- (b): 0 []
- D16: 16 ["F12 fresh","F12 again","F12 ownCi","F12 hostCi","F12b fresh","F12b again","F12b ownCi","F12b hostCi","W1 fresh","W1 again","W1 ownCi","W1 hostCi","W2 fresh","W2 again","W2 ownCi","W2 hostCi"]
- D16+(a): 0 []

## outcome other than main (error text aside)
- (a): 26 ["F12 over","F12 npmCi","F12b over","F12b npmCi","W1 over","W1 npmCi","W2 over","W2 npmCi","F12d fresh","F12d again","F12d ownCi","F12d hostCi","F12d over","F12d npmCi","F12g fresh","F12g again","F12g ownCi","F12g hostCi","F12g over","F12g npmCi","F12c fresh","F12c again","F12c ownCi","F12c hostCi","F12c over","F12c npmCi"]
- (b): 0 []
- D16: 29 ["F1 hostCi","F1 npmCi","F2 hostCi","F2 npmCi","F4 npmCi","F5 hostCi","F6 npmCi","F7 npmCi","F9 hostCi","F9 npmCi","F10 hostCi","F10 npmCi","F11 hostCi","F12 fresh","F12 again","F12 ownCi","F12 hostCi","F12b fresh","F12b again","F12b ownCi","F12b hostCi","W1 fresh","W1 again","W1 ownCi","W1 hostCi","W2 fresh","W2 again","W2 ownCi","W2 hostCi"]
- D16+(a): 39 ["F1 hostCi","F1 npmCi","F2 hostCi","F2 npmCi","F4 npmCi","F5 hostCi","F6 npmCi","F7 npmCi","F9 hostCi","F9 npmCi","F10 hostCi","F10 npmCi","F11 hostCi","F12 over","F12 npmCi","F12b over","F12b npmCi","W1 over","W1 npmCi","W2 over","W2 npmCi","F12d fresh","F12d again","F12d ownCi","F12d hostCi","F12d over","F12d npmCi","F12g fresh","F12g again","F12g ownCi","F12g hostCi","F12g over","F12g npmCi","F12c fresh","F12c again","F12c ownCi","F12c hostCi","F12c over","F12c npmCi"]
