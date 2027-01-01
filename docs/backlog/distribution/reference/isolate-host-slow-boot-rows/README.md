# Three `protocol` rows under a slow worker boot: before and after

Cited by `../../isolate-host-time-phase-rows-under-load.md` (2027-01-01). Machine: 8-core x86-64 Linux, Node 24.16.0. It is shared; runs only started while its 5-minute load was ≤ 24. The product mutants were never committed.

`run.sh <rev|WT> <BOOT_MS> <mutant> <CPUQuota|-> <tag> <-t filter>` does three things:
- It copies `protocol.test.ts` of a rev as a temp test. Its hostile `child.js` does `Atomics.wait` for `BOOT_MS` before reading its request (a slow boot), and each row prints a `READING`: the worker's acts and the settle, in ms from `runCode()`.
- It applies one mutant to `src` and rebuilds `dist`.
- It runs the rows on one thread under `quota.vitest.config.ts` (no globalSetup), restricted with `systemd-run --user --scope -p CPUQuota=…` when a quota is given.

Rows: A «a call frame of a run the consumer already settled…», B «a legal header with a never-completed payload…», C «accepted output is copied…». Old = #2253 head `cd666d6412` (= `main` `b0df052`); new = this PR. R = red, g = green, g! = green with nothing checked (no act before the settle, or counted before the flood).

| row | mutant | old, normal boot | old, slow boot | new, boot 0 / 2.3 / 6.2 s (none: also 4.7; C's mutant: 4.7, not 2.3) |
|---|---|---|---|---|
| A | none | g | g! at 0.5 and 2.3 s (no act) | g (both acts) |
| A | an ended call's `call` frame starts `f` (host-calls guard dropped) | R `[null]` | g! at 0.5 and 2.3 s | R `[null]` |
| B | none | g | g! at 2.3 s | g |
| B | FrameReader hands a partial payload over | R `stdout` 998 B | g! at 2.3 s | R |
| B | output frame legal size 1 + room (was 2 +) | R, violation | g! at 2.3 s | R |
| C | none | g | g! at 4.7 s, R at 6.2 s (`stdout` 0) | g |
| C | FdBytes keeps a view per frame | R 131074 | g! at 4.7 s (count 2) | R 131074 |

Past the deadline the new rows are red, never green. At a boot of 21 s all three are red: no act. At 19 s, B is red: its stall from the act was 960 ms, under 2000.

The settled-run row at its old 300 ms with the new `held` wait (`A300=1`), boot 2.3 s: red `not sent`, no act. The worker was retired after `STUCK_GRACE_MS` (1 s) before its boot ended.

Readings, new version, boot 0, the test's own scope under CPUQuota, 2 rounds each (ms from `runCode()`; margin to the test's threshold, both counted from zero):

| quota | A act | B act → settle (floor 2000) | C flood mark (deadline 20000) | slowest row (testTimeout 60000) |
|---|---|---|---|---|
| 30 % | 128–201 | 19817–19824, 9.9× | 496–507, 39× | 20.5 s, 2.9× |
| 3 % | 2099–2398, 8.3× to 20000 | 17703–17821, 8.9× | 6601–7198, 2.8× | 25.5 s, 2.4× |

At 3 % with the old per-frame `f()` (its arrays built per frame) the flood's mark came at 15.0 and 16.1 s, and once it was not done by 20 s. With one frame built once: 8.1–8.4 s in two more rounds (`C_ONE=1`, 120 s deadline). The modes `C120`, `C_ONE` and `C_BATCH` edit a working text of the row that no commit has: on this PR's test they stop at their own assert.
