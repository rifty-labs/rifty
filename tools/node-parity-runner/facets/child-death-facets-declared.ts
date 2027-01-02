/**
 * The declared cells of the child-death facets (`child-death-facets-program.ts`); any cell not here
 * is compared live with Node 24.16.0. Node 24.16.0: 50 runs a cell (55–85 for kinds 4 and 5), `main`
 * 080cf6650b: 40 (55); `kill`/`pidkill`/`dispose` in and after `'exit'`: 50 a side, `main` a67e8dc1ca;
 * 8 cores at load 10–60, 2027-01-02. One declaration for every line: Node's
 * order of a fork's `'exit'` and `'disconnect'` is a race, `'exit'` first in 56 of the 6769 lines where
 * one follows the other (39 cells); its majority, `'disconnect'` first, is declared (`main`: always).
 * Node side again, 100 runs a point, WSL2 with 20 logical CPUs, 2027-01-02: `CPUQuota` 25/50/100/200 %,
 * 1/2/4 CPUs, no limit 16 at once: a live cell with a second answer became a `race` of 800 runs; `spawn pair
 * before wbig` gave none, declared from CI. Frequencies are those of the machine and load taken: under
 * another the most frequent is at times another (listed in PR #2387).
 * `fork pair end-t2 read` (declared): rifty itself answered another way in 1 of 30 runs on 2 CPUs (load 14 at
 * its end; the same host timers as the `facets-races/` cells); the table run by command can red on it.
 * A row: `cell | state | Node's runs | Node's answer[ | main's answer]`.
 * - `race`: Node gave more than one answer; its most frequent is declared, rifty must give it.
 * - otherwise a known difference of `main` (kinds joined by `+`): rifty must give `main`'s answer,
 *   so the row reds when `main` starts answering as Node (the log's `-` line is then `main`'s old answer,
 *   not Node's). The change takes the row out where Node was unanimous; a row with `main's m/N` becomes
 *   a `race`: compared live it would flip. So does one of the 35 rows (of 114 unanimous in their own runs)
 *   that gave another answer in the 800 runs (listed in PR #2387). Node's live answer is not checked here.
 *   `main's m/N`: how often Node gave `main`'s answer, where Node gave more than one.
 * Most frequent is not always over half (12 rows), and a near tie is not settled: `fork one exit`
 * `send`, `wsmall`, `wbig`, `end` (the callback before or after `'close'`) are one race of two answers,
 * 52/38, 46/44, 44/46, 52/38 in 90 runs (these and 40 later): `race` or `dead-*` there is chance. So is the
 * first answer of `output-ends` rows, its two first answers in 120 runs: `fork one exit streams` 62/53,
 * `fork helper` `imm` 58/51, `after` 57/50, `exit` 49/41, `fork pair exit streams` 29/23 (`main` gave none).
 * Kinds of a child's death by a signal (B13(a), `docs/backlog/runtime-js/child-lifecycle-gaps.md`); in
 * 38 `helper` rows with one of them the signal kills the sibling, and the child read ends by itself:
 * - `heard-at-once`: a killed child is heard in its kill's turn: `'exit'` before the parent's next
 *   microtask, the pid `ESRCH`, `kill()` false, the codes set.
 * - `sibling-in-exit`: two killed together; in the first one's `'exit'` the second's `kill()` still answers `true`.
 * - `pid-gone-first`: a dead fork's pid is `ESRCH` while its codes are `null` and, but for `end-t2`
 *   and `helper exit`, its channel open (kind 4 for `fork`).
 * - `dead-stdin`, `dead-ipc`: a write, `end()` or `send()` to a child dead, or about to be (`before`):
 *   code or callback time.
 * - `output-ends`: the ends of its output and of stdin against `'exit'`/`'close'`/`'disconnect'`.
 * - `disconnect-close`: `disconnect()` of a dead fork.
 * - `own-end-order`: a sibling killed, the child ends by itself: its `'exit'` (`turns15`, kind 5) or its
 *   `'disconnect'` (`fork helper exit`) is heard before the sibling's `'exit'`.
 * Kinds that are not a death by a signal (same record, §Not a death by a signal):
 * - `own-end-at-once`: a child that ends by itself (`'go'` on stdin or IPC) is heard by the
 *   parent's next microtask (`spawn`), or gone by its next `setImmediate` and heard later (`fork`).
 * - `no-dispose`: `ChildProcess` has no `Symbol.dispose` (TypeError).
 * - `members`: seven fields public in JS, not in Node: `handle`, `ownerProcess`, `ownerBootstrap`,
 *   `inboundIpc`, `finishIpc`, `emitToOwner`, `cwd`.
 */
const ROWS = `
spawn one end-imm2 read | race | 57/58 | end; exit null SIGTERM; close null SIGTERM; ACT pid ESRCH killed false code null sig SIGTERM conn false chan false
spawn one end-t2 read | race | 57/58 | end; exit null SIGTERM; close null SIGTERM; ACT pid ESRCH killed false code null sig SIGTERM conn false chan false
spawn pair end-t2 read | race | 57/58 | end; exit null SIGTERM; close null SIGTERM; ACT pid ESRCH killed false code null sig SIGTERM conn false chan false
spawn one end-imm4 read | race | 54/58 | end; exit null SIGTERM; close null SIGTERM; ACT pid ESRCH killed false code null sig SIGTERM conn false chan false
spawn pair end-imm2 read | race | 55/58 | end; exit null SIGTERM; close null SIGTERM; ACT pid ESRCH killed false code null sig SIGTERM conn false chan false
spawn pair end-imm4 read | race | 54/58 | end; exit null SIGTERM; close null SIGTERM; ACT pid ESRCH killed false code null sig SIGTERM conn false chan false
spawn helper turns15 order | own-end-order | 55/55 | kid; own 5; timer50 | own 5; kid; timer50
fork one end-t2 read | pid-gone-first | 82/85, main's 0/85 | disconnect; end; exit null SIGTERM; close null SIGTERM; ACT pid ESRCH killed false code null sig SIGTERM conn false chan false | end; disconnect; ACT pid ESRCH killed false code null sig null conn false chan false; exit null SIGTERM; close null SIGTERM
fork pair end-t2 read | pid-gone-first | 84/85, main's 0/85 | disconnect; end; exit null SIGTERM; close null SIGTERM; ACT pid ESRCH killed false code null sig SIGTERM conn false chan false | end; disconnect; ACT pid ESRCH killed false code null sig null conn false chan false; exit null SIGTERM; close null SIGTERM
spawn one before dispose | no-dispose | 50/50 | ACT undefined; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; exit null SIGTERM; close null SIGTERM
spawn one before streams | output-ends | 47/50, main's 0/50 | ACT -; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close | ACT -; stdout-end; exit null SIGTERM; stderr-end; stdin-close; stdout-close; stderr-close; close null SIGTERM
spawn one micro read | heard-at-once | 50/50 | ACT pid true killed false code null sig null conn false chan false; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT pid ESRCH killed false code null sig SIGTERM conn false chan false; close null SIGTERM
spawn one micro kill | heard-at-once | 50/50 | ACT true killed true; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT false killed false; close null SIGTERM
spawn one micro kill0 | heard-at-once | 50/50 | ACT true; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT false; close null SIGTERM
spawn one micro pidkill | heard-at-once | 50/50 | ACT true; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT ESRCH; close null SIGTERM
spawn one micro dispose | no-dispose+heard-at-once | 50/50 | ACT undefined; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT threw TypeError; close null SIGTERM
spawn one micro wsmall | heard-at-once+dead-stdin | 50/50 | ACT true; cb ok; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT false; cb ERR_STREAM_DESTROYED; close null SIGTERM
spawn one micro wbig | heard-at-once+dead-stdin | 50/50 | ACT false; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT false; cb ERR_STREAM_DESTROYED; close null SIGTERM
spawn one micro end | heard-at-once+dead-stdin | 50/50 | ACT ended; cb ok; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT ended; cb ERR_STREAM_DESTROYED; close null SIGTERM
spawn one micro refs | heard-at-once | 50/50 | ACT undefined undefined; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT undefined undefined; close null SIGTERM
spawn one micro streams | heard-at-once+output-ends | 47/50, main's 0/50 | ACT -; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close | stdout-end; exit null SIGTERM; ACT -; stderr-end; stdin-close; stdout-close; stderr-close; close null SIGTERM
spawn one imm read | heard-at-once | 50/50 | ACT pid true killed false code null sig null conn false chan false; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT pid ESRCH killed false code null sig SIGTERM conn false chan false
spawn one imm kill | heard-at-once | 50/50 | ACT true killed true; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT false killed false
spawn one imm kill0 | heard-at-once | 50/50 | ACT true; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT false
spawn one imm pidkill | heard-at-once | 50/50 | ACT true; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT ESRCH
spawn one imm dispose | no-dispose+heard-at-once | 50/50 | ACT undefined; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT threw TypeError
spawn one imm wsmall | heard-at-once+dead-stdin | 50/50 | ACT true; cb ok; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT false; cb ERR_STREAM_DESTROYED
spawn one imm wbig | heard-at-once+dead-stdin | 50/50 | ACT false; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT false; cb ERR_STREAM_DESTROYED
spawn one imm end | heard-at-once+dead-stdin | 50/50 | ACT ended; cb ok; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT ended; cb ERR_STREAM_DESTROYED
spawn one imm refs | heard-at-once | 50/50 | ACT undefined undefined; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT undefined undefined
spawn one imm streams | heard-at-once+output-ends | 49/50, main's 0/50 | ACT -; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close | stdout-end; exit null SIGTERM; stderr-end; stdin-close; stdout-close; stderr-close; close null SIGTERM; ACT -
spawn one exit dispose | no-dispose | 50/50 | ACT there; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; exit null SIGTERM; close null SIGTERM
spawn one exit wsmall | dead-stdin | 48/50, main's 2/50 | ACT false; exit null SIGTERM; close null SIGTERM; cb ERR_STREAM_DESTROYED | ACT false; exit null SIGTERM; cb ERR_STREAM_DESTROYED; close null SIGTERM
spawn one exit wbig | dead-stdin | 47/50, main's 3/50 | ACT false; exit null SIGTERM; close null SIGTERM; cb ERR_STREAM_DESTROYED | ACT false; exit null SIGTERM; cb ERR_STREAM_DESTROYED; close null SIGTERM
spawn one exit end | dead-stdin | 46/50, main's 4/50 | ACT ended; exit null SIGTERM; close null SIGTERM; cb ERR_STREAM_DESTROYED | ACT ended; exit null SIGTERM; cb ERR_STREAM_DESTROYED; close null SIGTERM
spawn one exit streams | output-ends | 49/50, main's 0/50 | stderr-end; stdout-end; stdout-close; stderr-close; ACT -; exit null SIGTERM; close null SIGTERM; stdin-close | stdout-end; ACT -; exit null SIGTERM; stderr-end; stdin-close; stdout-close; stderr-close; close null SIGTERM
spawn one after dispose | no-dispose | 50/50 | exit null SIGTERM; close null SIGTERM; ACT there | exit null SIGTERM; close null SIGTERM; ACT threw TypeError
spawn one after streams | output-ends | 47/50, main's 0/50 | stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close; ACT - | stdout-end; exit null SIGTERM; stderr-end; stdin-close; stdout-close; stderr-close; close null SIGTERM; ACT -
spawn pair before dispose | no-dispose | 50/50 | ACT undefined; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; exit null SIGTERM; close null SIGTERM
spawn pair before wbig | race | 800/800, ECANCELED on CI run 53274949919 | ACT false; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM
spawn pair before streams | output-ends | 36/50, main's 0/50 | ACT -; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close | ACT -; stdout-end; exit null SIGTERM; stderr-end; stdin-close; stdout-close; stderr-close; close null SIGTERM
spawn pair micro read | heard-at-once | 50/50 | ACT pid true killed false code null sig null conn false chan false; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT pid ESRCH killed false code null sig SIGTERM conn false chan false; close null SIGTERM
spawn pair micro kill | heard-at-once | 50/50 | ACT true killed true; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT false killed false; close null SIGTERM
spawn pair micro kill0 | heard-at-once | 50/50 | ACT true; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT false; close null SIGTERM
spawn pair micro pidkill | heard-at-once | 50/50 | ACT true; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT ESRCH; close null SIGTERM
spawn pair micro dispose | no-dispose+heard-at-once | 50/50 | ACT undefined; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT threw TypeError; close null SIGTERM
spawn pair micro wsmall | heard-at-once+dead-stdin | 50/50 | ACT true; cb ok; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT false; cb ERR_STREAM_DESTROYED; close null SIGTERM
spawn pair micro wbig | heard-at-once+dead-stdin | 50/50 | ACT false; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT false; cb ERR_STREAM_DESTROYED; close null SIGTERM
spawn pair micro end | heard-at-once+dead-stdin | 50/50 | ACT ended; cb ok; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT ended; cb ERR_STREAM_DESTROYED; close null SIGTERM
spawn pair micro refs | heard-at-once | 50/50 | ACT undefined undefined; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; ACT undefined undefined; close null SIGTERM
spawn pair micro streams | heard-at-once+output-ends | 31/50, main's 0/50 | ACT -; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close | stdout-end; exit null SIGTERM; ACT -; stderr-end; stdin-close; stdout-close; stderr-close; close null SIGTERM
spawn pair imm read | heard-at-once | 50/50 | ACT pid true killed false code null sig null conn false chan false; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT pid ESRCH killed false code null sig SIGTERM conn false chan false
spawn pair imm kill | heard-at-once | 50/50 | ACT true killed true; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT false killed false
spawn pair imm kill0 | heard-at-once | 50/50 | ACT true; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT false
spawn pair imm pidkill | heard-at-once | 50/50 | ACT true; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT ESRCH
spawn pair imm dispose | no-dispose+heard-at-once | 50/50 | ACT undefined; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT threw TypeError
spawn pair imm wsmall | heard-at-once+dead-stdin | 50/50 | ACT true; cb ok; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT false; cb ERR_STREAM_DESTROYED
spawn pair imm wbig | heard-at-once+dead-stdin | 50/50 | ACT false; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT false; cb ERR_STREAM_DESTROYED
spawn pair imm end | heard-at-once+dead-stdin | 50/50 | ACT ended; cb ok; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT ended; cb ERR_STREAM_DESTROYED
spawn pair imm refs | heard-at-once | 50/50 | ACT undefined undefined; exit null SIGTERM; close null SIGTERM | exit null SIGTERM; close null SIGTERM; ACT undefined undefined
spawn pair imm streams | heard-at-once+output-ends | 41/50, main's 0/50 | ACT -; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close | stdout-end; exit null SIGTERM; stderr-end; stdin-close; stdout-close; stderr-close; close null SIGTERM; ACT -
spawn pair exit read | race | 27/50 | ACT pid ESRCH killed false code null sig null conn false chan false; exit null SIGTERM; close null SIGTERM
spawn pair exit kill | sibling-in-exit | 28/50, main's 11/50 | ACT false killed false; exit null SIGTERM; close null SIGTERM | ACT true killed true; exit null SIGTERM; close null SIGTERM
spawn pair exit kill0 | sibling-in-exit | 23/50, main's 13/50 | ACT false; exit null SIGTERM; close null SIGTERM | ACT true; exit null SIGTERM; close null SIGTERM
spawn pair exit pidkill | race | 30/50 | ACT ESRCH; exit null SIGTERM; close null SIGTERM
spawn pair exit dispose | no-dispose | 41/50, main's 0/50 | ACT there; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; exit null SIGTERM; close null SIGTERM
spawn pair exit wsmall | race | 31/50 | ACT false; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM
spawn pair exit wbig | race | 34/50 | ACT false; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM
spawn pair exit end | race | 25/50 | ACT ended; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM
spawn pair exit refs | race | 33/50 | ACT undefined undefined; exit null SIGTERM; close null SIGTERM
spawn pair exit streams | output-ends | 23/50, main's 0/50 | stderr-end; stdout-end; stdout-close; stderr-close; ACT -; exit null SIGTERM; close null SIGTERM; stdin-close | ACT -; stdout-end; exit null SIGTERM; stderr-end; stdin-close; stdout-close; stderr-close; close null SIGTERM
spawn pair after dispose | no-dispose | 50/50 | exit null SIGTERM; close null SIGTERM; ACT there | exit null SIGTERM; close null SIGTERM; ACT threw TypeError
spawn pair after streams | output-ends | 39/50, main's 0/50 | stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close; ACT - | stdout-end; exit null SIGTERM; stderr-end; stdin-close; stdout-close; stderr-close; close null SIGTERM; ACT -
spawn helper before kill | race | 769/800 | ACT true killed true; exit null SIGTERM; close null SIGTERM
spawn helper before pidkill | dead-stdin | 50/50 | ACT true; exit null SIGTERM; close null SIGTERM | ACT true; stdin EPIPE; exit null SIGTERM; close null SIGTERM
spawn helper before dispose | no-dispose | 50/50 | ACT undefined; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; exit 5 null; close 5 null
spawn helper before streams | output-ends | 44/50, main's 0/50 | ACT -; stderr-end; stdout-end; stdout-close; stderr-close; exit 5 null; close 5 null; stdin-close | ACT -; exit 5 null; stdin-close; stdout-end; stderr-end; stdout-close; stderr-close; close 5 null
spawn helper micro read | own-end-at-once | 50/50 | ACT pid true killed false code null sig null conn false chan false; exit 5 null; close 5 null | exit 5 null; ACT pid ESRCH killed false code 5 sig null conn false chan false; close 5 null
spawn helper micro kill | own-end-at-once | 50/50 | ACT true killed true; exit null SIGTERM; close null SIGTERM | exit 5 null; ACT false killed false; close 5 null
spawn helper micro kill0 | own-end-at-once | 50/50 | ACT true; exit 5 null; close 5 null | exit 5 null; ACT false; close 5 null
spawn helper micro pidkill | own-end-at-once | 50/50 | ACT true; exit null SIGTERM; close null SIGTERM | exit 5 null; ACT ESRCH; close 5 null
spawn helper micro dispose | no-dispose+own-end-at-once | 50/50 | ACT undefined; exit null SIGTERM; close null SIGTERM | exit 5 null; ACT threw TypeError; close 5 null
spawn helper micro wsmall | own-end-at-once+dead-stdin | 50/50 | ACT true; cb ok; exit 5 null; close 5 null | exit 5 null; ACT false; cb ERR_STREAM_DESTROYED; close 5 null
spawn helper micro wbig | own-end-at-once+dead-stdin | 50/50 | ACT false; cb EPIPE; stdin EPIPE; exit 5 null; close 5 null | exit 5 null; ACT false; cb ERR_STREAM_DESTROYED; close 5 null
spawn helper micro end | own-end-at-once+dead-stdin | 50/50 | ACT ended; cb ok; exit 5 null; close 5 null | exit 5 null; ACT ended; cb ERR_STREAM_DESTROYED; close 5 null
spawn helper micro refs | own-end-at-once | 50/50 | ACT undefined undefined; exit 5 null; close 5 null | exit 5 null; ACT undefined undefined; close 5 null
spawn helper micro streams | own-end-at-once+output-ends | 43/50, main's 0/50 | ACT -; stderr-end; stdout-end; stdout-close; stderr-close; exit 5 null; close 5 null; stdin-close | exit 5 null; stdin-close; ACT -; stdout-end; stderr-end; stdout-close; stderr-close; close 5 null
spawn helper imm read | own-end-at-once | 50/50 | ACT pid true killed false code null sig null conn false chan false; exit 5 null; close 5 null | exit 5 null; close 5 null; ACT pid ESRCH killed false code 5 sig null conn false chan false
spawn helper imm kill | own-end-at-once | 50/50 | ACT true killed true; exit null SIGTERM; close null SIGTERM | exit 5 null; close 5 null; ACT false killed false
spawn helper imm kill0 | own-end-at-once | 50/50 | ACT true; exit 5 null; close 5 null | exit 5 null; close 5 null; ACT false
spawn helper imm pidkill | own-end-at-once | 50/50 | ACT true; exit null SIGTERM; close null SIGTERM | exit 5 null; close 5 null; ACT ESRCH
spawn helper imm dispose | no-dispose+own-end-at-once | 50/50 | ACT undefined; exit null SIGTERM; close null SIGTERM | exit 5 null; close 5 null; ACT threw TypeError
spawn helper imm wsmall | own-end-at-once+dead-stdin | 50/50 | ACT true; cb ok; exit 5 null; close 5 null | exit 5 null; close 5 null; ACT false; cb ERR_STREAM_DESTROYED
spawn helper imm wbig | own-end-at-once+dead-stdin | 50/50 | ACT false; cb EPIPE; stdin EPIPE; exit 5 null; close 5 null | exit 5 null; close 5 null; ACT false; cb ERR_STREAM_DESTROYED
spawn helper imm end | own-end-at-once+dead-stdin | 50/50 | ACT ended; cb ok; exit 5 null; close 5 null | exit 5 null; close 5 null; ACT ended; cb ERR_STREAM_DESTROYED
spawn helper imm refs | own-end-at-once | 50/50 | ACT undefined undefined; exit 5 null; close 5 null | exit 5 null; close 5 null; ACT undefined undefined
spawn helper imm streams | own-end-at-once+output-ends | 47/50, main's 0/50 | ACT -; stderr-end; stdout-end; stdout-close; stderr-close; exit 5 null; close 5 null; stdin-close | exit 5 null; stdin-close; stdout-end; stderr-end; stdout-close; stderr-close; close 5 null; ACT -
spawn helper exit read | own-end-at-once | 34/50, main's 0/50 | ACT pid true killed false code null sig null conn false chan false; exit 5 null; close 5 null | exit 5 null; ACT pid ESRCH killed false code 5 sig null conn false chan false; close 5 null
spawn helper exit kill | own-end-at-once | 37/50, main's 0/50 | ACT true killed true; exit 5 null; close 5 null | exit 5 null; ACT false killed false; close 5 null
spawn helper exit kill0 | own-end-at-once | 41/50, main's 0/50 | ACT true; exit 5 null; close 5 null | exit 5 null; ACT false; close 5 null
spawn helper exit pidkill | own-end-at-once | 42/50, main's 0/50 | ACT true; exit 5 null; close 5 null | exit 5 null; ACT ESRCH; close 5 null
spawn helper exit dispose | no-dispose+own-end-at-once | 50/50 | ACT there; exit 5 null; close 5 null | exit 5 null; ACT threw TypeError; close 5 null
spawn helper exit wsmall | own-end-at-once+dead-stdin | 39/50, main's 0/50 | ACT true; cb ok; exit 5 null; close 5 null | exit 5 null; ACT false; cb ERR_STREAM_DESTROYED; close 5 null
spawn helper exit wbig | own-end-at-once+dead-stdin | 48/50, main's 0/50 | ACT false; cb EPIPE; stdin EPIPE; exit 5 null; close 5 null | exit 5 null; ACT false; cb ERR_STREAM_DESTROYED; close 5 null
spawn helper exit end | own-end-at-once+dead-stdin | 26/50, main's 0/50 | ACT ended; cb ok; exit 5 null; close 5 null | exit 5 null; ACT ended; cb ERR_STREAM_DESTROYED; close 5 null
spawn helper exit refs | own-end-at-once | 46/50, main's 0/50 | ACT undefined undefined; exit 5 null; close 5 null | exit 5 null; ACT undefined undefined; close 5 null
spawn helper exit streams | own-end-at-once+output-ends | 40/50, main's 0/50 | ACT -; stderr-end; stdout-end; stdout-close; stderr-close; exit 5 null; close 5 null; stdin-close | exit 5 null; stdin-close; ACT -; stdout-end; stderr-end; stdout-close; stderr-close; close 5 null
spawn helper after dispose | no-dispose | 50/50 | exit 5 null; close 5 null; ACT there | exit 5 null; close 5 null; ACT threw TypeError
spawn helper after streams | output-ends | 46/50, main's 0/50 | stderr-end; stdout-end; stdout-close; stderr-close; exit 5 null; close 5 null; stdin-close; ACT - | exit 5 null; stdin-close; stdout-end; stderr-end; stdout-close; stderr-close; close 5 null; ACT -
fork one before dispose | no-dispose | 50/50 | ACT undefined; disconnect; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; disconnect; exit null SIGTERM; close null SIGTERM
fork one before wbig | dead-stdin | 50/50 | ACT false; disconnect; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM | ACT false; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork one before streams | output-ends | 23/50, main's 0/50 | ACT -; disconnect; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close | ACT -; stdout-end; stderr-end; stdout-close; stderr-close; disconnect; exit null SIGTERM; stdin-close; close null SIGTERM
fork one micro read | pid-gone-first | 50/50 | ACT pid true killed false code null sig null conn true chan true; disconnect; exit null SIGTERM; close null SIGTERM | ACT pid ESRCH killed false code null sig null conn true chan true; disconnect; exit null SIGTERM; close null SIGTERM
fork one micro pidkill | pid-gone-first | 50/50 | ACT true; disconnect; exit null SIGTERM; close null SIGTERM | ACT ESRCH; disconnect; exit null SIGTERM; close null SIGTERM
fork one micro dispose | no-dispose | 50/50 | ACT undefined; disconnect; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; disconnect; exit null SIGTERM; close null SIGTERM
fork one micro disconnect | disconnect-close | 50/50 | ACT undefined; disconnect; exit null SIGTERM; NO-CLOSE | ACT undefined; disconnect; exit null SIGTERM; close null SIGTERM
fork one micro wsmall | dead-stdin | 50/50 | ACT true; cb ok; disconnect; exit null SIGTERM; close null SIGTERM | ACT false; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork one micro wbig | dead-stdin | 50/50 | ACT false; disconnect; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM | ACT false; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork one micro end | dead-stdin | 50/50 | ACT ended; cb ok; disconnect; exit null SIGTERM; close null SIGTERM | ACT ended; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork one micro streams | output-ends | 33/50, main's 0/50 | ACT -; disconnect; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close | stdout-end; ACT -; stderr-end; stdout-close; stderr-close; disconnect; exit null SIGTERM; stdin-close; close null SIGTERM
fork one imm read | pid-gone-first | 49/50, main's 0/50 | ACT pid true killed false code null sig null conn true chan true; disconnect; exit null SIGTERM; close null SIGTERM | ACT pid ESRCH killed false code null sig null conn true chan true; disconnect; exit null SIGTERM; close null SIGTERM
fork one imm pidkill | pid-gone-first | 50/50 | ACT true; disconnect; exit null SIGTERM; close null SIGTERM | ACT ESRCH; disconnect; exit null SIGTERM; close null SIGTERM
fork one imm dispose | no-dispose | 50/50 | ACT undefined; disconnect; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; disconnect; exit null SIGTERM; close null SIGTERM
fork one imm send | race | 799/800 | ACT true; cb ok; disconnect; exit null SIGTERM; close null SIGTERM
fork one imm disconnect | disconnect-close | 50/50 | ACT undefined; disconnect; exit null SIGTERM; NO-CLOSE | ACT undefined; disconnect; exit null SIGTERM; close null SIGTERM
fork one imm wsmall | dead-stdin | 50/50 | ACT true; cb ok; disconnect; exit null SIGTERM; close null SIGTERM | ACT false; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork one imm wbig | dead-stdin | 50/50 | ACT false; disconnect; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM | ACT false; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork one imm end | dead-stdin | 50/50 | ACT ended; cb ok; disconnect; exit null SIGTERM; close null SIGTERM | ACT ended; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork one imm streams | output-ends | 33/50, main's 0/50 | ACT -; disconnect; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close | stdout-end; stderr-end; stdout-close; stderr-close; ACT -; disconnect; exit null SIGTERM; stdin-close; close null SIGTERM
fork one exit dispose | no-dispose | 50/50 | disconnect; ACT there; exit null SIGTERM; close null SIGTERM | disconnect; ACT threw TypeError; exit null SIGTERM; close null SIGTERM
fork one exit send | dead-ipc | 30/50, main's 20/50 | disconnect; ACT false; exit null SIGTERM; close null SIGTERM; cb ERR_IPC_CHANNEL_CLOSED | disconnect; ACT false; exit null SIGTERM; cb ERR_IPC_CHANNEL_CLOSED; close null SIGTERM
fork one exit wsmall | dead-stdin | 28/50, main's 22/50 | disconnect; ACT false; exit null SIGTERM; close null SIGTERM; cb ERR_STREAM_DESTROYED | disconnect; ACT false; exit null SIGTERM; cb ERR_STREAM_DESTROYED; close null SIGTERM
fork one exit wbig | race | 27/50 | disconnect; ACT false; exit null SIGTERM; cb ERR_STREAM_DESTROYED; close null SIGTERM
fork one exit end | dead-stdin | 29/50, main's 21/50 | disconnect; ACT ended; exit null SIGTERM; close null SIGTERM; cb ERR_STREAM_DESTROYED | disconnect; ACT ended; exit null SIGTERM; cb ERR_STREAM_DESTROYED; close null SIGTERM
fork one exit streams | output-ends | 30/50, main's 0/50 | disconnect; stderr-end; stdout-end; stdout-close; stderr-close; ACT -; exit null SIGTERM; close null SIGTERM; stdin-close | stdout-end; stderr-end; stdout-close; stderr-close; disconnect; ACT -; exit null SIGTERM; stdin-close; close null SIGTERM
fork one after dispose | no-dispose | 50/50 | disconnect; exit null SIGTERM; close null SIGTERM; ACT there | disconnect; exit null SIGTERM; close null SIGTERM; ACT threw TypeError
fork one after streams | output-ends | 26/50, main's 0/50 | disconnect; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close; ACT - | stdout-end; stderr-end; stdout-close; stderr-close; disconnect; exit null SIGTERM; stdin-close; close null SIGTERM; ACT -
fork pair before dispose | no-dispose | 50/50 | ACT undefined; disconnect; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; disconnect; exit null SIGTERM; close null SIGTERM
fork pair before wbig | dead-stdin | 50/50 | ACT false; disconnect; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM | ACT false; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork pair before streams | output-ends | 24/50, main's 0/50 | ACT -; disconnect; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close | ACT -; stdout-end; stderr-end; stdout-close; stderr-close; disconnect; exit null SIGTERM; stdin-close; close null SIGTERM
fork pair micro read | pid-gone-first | 50/50 | ACT pid true killed false code null sig null conn true chan true; disconnect; exit null SIGTERM; close null SIGTERM | ACT pid ESRCH killed false code null sig null conn true chan true; disconnect; exit null SIGTERM; close null SIGTERM
fork pair micro pidkill | pid-gone-first | 50/50 | ACT true; disconnect; exit null SIGTERM; close null SIGTERM | ACT ESRCH; disconnect; exit null SIGTERM; close null SIGTERM
fork pair micro dispose | no-dispose | 50/50 | ACT undefined; disconnect; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; disconnect; exit null SIGTERM; close null SIGTERM
fork pair micro send | race | 799/800 | ACT true; cb ok; disconnect; exit null SIGTERM; close null SIGTERM
fork pair micro disconnect | disconnect-close | 50/50 | ACT undefined; disconnect; exit null SIGTERM; NO-CLOSE | ACT undefined; disconnect; exit null SIGTERM; close null SIGTERM
fork pair micro wsmall | dead-stdin | 50/50 | ACT true; cb ok; disconnect; exit null SIGTERM; close null SIGTERM | ACT false; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork pair micro wbig | dead-stdin | 50/50 | ACT false; disconnect; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM | ACT false; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork pair micro end | dead-stdin | 50/50 | ACT ended; cb ok; disconnect; exit null SIGTERM; close null SIGTERM | ACT ended; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork pair micro streams | output-ends | 27/50, main's 0/50 | ACT -; disconnect; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close | stdout-end; ACT -; stderr-end; stdout-close; stderr-close; disconnect; exit null SIGTERM; stdin-close; close null SIGTERM
fork pair imm read | pid-gone-first | 50/50 | ACT pid true killed false code null sig null conn true chan true; disconnect; exit null SIGTERM; close null SIGTERM | ACT pid ESRCH killed false code null sig null conn true chan true; disconnect; exit null SIGTERM; close null SIGTERM
fork pair imm kill | race | 799/800 | ACT true killed true; disconnect; exit null SIGTERM; close null SIGTERM
fork pair imm pidkill | pid-gone-first | 50/50 | ACT true; disconnect; exit null SIGTERM; close null SIGTERM | ACT ESRCH; disconnect; exit null SIGTERM; close null SIGTERM
fork pair imm dispose | no-dispose | 50/50 | ACT undefined; disconnect; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; disconnect; exit null SIGTERM; close null SIGTERM
fork pair imm send | race | 778/800 | ACT true; cb ok; disconnect; exit null SIGTERM; close null SIGTERM
fork pair imm disconnect | disconnect-close | 50/50 | ACT undefined; disconnect; exit null SIGTERM; NO-CLOSE | ACT undefined; disconnect; exit null SIGTERM; close null SIGTERM
fork pair imm wsmall | dead-stdin | 50/50 | ACT true; cb ok; disconnect; exit null SIGTERM; close null SIGTERM | ACT false; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork pair imm wbig | dead-stdin | 50/50 | ACT false; disconnect; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM | ACT false; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork pair imm end | dead-stdin | 50/50 | ACT ended; cb ok; disconnect; exit null SIGTERM; close null SIGTERM | ACT ended; cb EPIPE; stdin EPIPE; disconnect; exit null SIGTERM; close null SIGTERM
fork pair imm streams | output-ends | 27/50, main's 0/50 | ACT -; disconnect; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close | stdout-end; stderr-end; stdout-close; stderr-close; ACT -; disconnect; exit null SIGTERM; stdin-close; close null SIGTERM
fork pair exit read | race | 26/50 | disconnect; ACT pid ESRCH killed false code null sig null conn false chan false; exit null SIGTERM; close null SIGTERM
fork pair exit kill | sibling-in-exit | 25/50, main's 5/50 | disconnect; ACT false killed false; exit null SIGTERM; close null SIGTERM | disconnect; ACT true killed true; exit null SIGTERM; close null SIGTERM
fork pair exit kill0 | sibling-in-exit | 24/50, main's 7/50 | disconnect; ACT false; exit null SIGTERM; close null SIGTERM | disconnect; ACT true; exit null SIGTERM; close null SIGTERM
fork pair exit pidkill | race | 23/50 | disconnect; ACT ESRCH; exit null SIGTERM; close null SIGTERM
fork pair exit dispose | no-dispose | 32/50, main's 0/50 | disconnect; ACT there; exit null SIGTERM; close null SIGTERM | disconnect; ACT threw TypeError; exit null SIGTERM; close null SIGTERM
fork pair exit send | race | 30/50 | disconnect; ACT false; cb ERR_IPC_CHANNEL_CLOSED; exit null SIGTERM; close null SIGTERM
fork pair exit disconnect | race | 29/50 | disconnect; error ERR_IPC_DISCONNECTED; ACT undefined; exit null SIGTERM; close null SIGTERM
fork pair exit wsmall | race | 29/50 | disconnect; ACT false; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM
fork pair exit wbig | race | 24/50 | disconnect; ACT false; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM
fork pair exit end | race | 31/50 | disconnect; ACT ended; cb EPIPE; stdin EPIPE; exit null SIGTERM; close null SIGTERM
fork pair exit refs | race | 29/50 | disconnect; ACT undefined undefined; exit null SIGTERM; close null SIGTERM
fork pair exit streams | output-ends | 12/50, main's 0/50 | disconnect; stderr-end; stdout-end; stdout-close; stderr-close; ACT -; exit null SIGTERM; close null SIGTERM; stdin-close | stdout-end; stderr-end; stdout-close; stderr-close; disconnect; ACT -; exit null SIGTERM; stdin-close; close null SIGTERM
fork pair after dispose | no-dispose | 50/50 | disconnect; exit null SIGTERM; close null SIGTERM; ACT there | disconnect; exit null SIGTERM; close null SIGTERM; ACT threw TypeError
fork pair after streams | output-ends | 27/50, main's 0/50 | disconnect; stderr-end; stdout-end; stdout-close; stderr-close; exit null SIGTERM; close null SIGTERM; stdin-close; ACT - | stdout-end; stderr-end; stdout-close; stderr-close; disconnect; exit null SIGTERM; stdin-close; close null SIGTERM; ACT -
fork helper before kill | race | 796/800 | ACT true killed true; disconnect; exit null SIGTERM; close null SIGTERM
fork helper before dispose | no-dispose | 50/50 | ACT undefined; disconnect; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; disconnect; exit 5 null; close 5 null
fork helper before wbig | dead-stdin | 50/50 | ACT false; disconnect; cb EPIPE; stdin EPIPE; exit 5 null; close 5 null | ACT false; cb ok; disconnect; exit 5 null; close 5 null
fork helper before streams | output-ends | 25/50, main's 0/50 | ACT -; disconnect; stderr-end; stderr-close; stdout-end; exit 5 null; stdin-close; close 5 null; stdout-close | ACT -; stdout-end; stderr-end; stdout-close; stderr-close; disconnect; exit 5 null; stdin-close; close 5 null
fork helper micro kill | own-end-at-once | 50/50 | ACT true killed true; disconnect; exit null SIGTERM; close null SIGTERM | ACT true killed true; disconnect; exit 5 null; close 5 null
fork helper micro pidkill | race | 49/50 | ACT true; disconnect; exit null SIGTERM; close null SIGTERM
fork helper micro dispose | no-dispose | 50/50 | ACT undefined; disconnect; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; disconnect; exit 5 null; close 5 null
fork helper micro wbig | dead-stdin | 50/50 | ACT false; disconnect; cb EPIPE; stdin EPIPE; exit 5 null; close 5 null | ACT false; cb EPIPE; stdin EPIPE; disconnect; exit 5 null; close 5 null
fork helper micro streams | output-ends | 29/50, main's 0/50 | ACT -; disconnect; stderr-end; stdout-end; stdout-close; stderr-close; exit 5 null; close 5 null; stdin-close | ACT -; stdout-end; stderr-end; stdout-close; stderr-close; disconnect; exit 5 null; stdin-close; close 5 null
fork helper imm read | pid-gone-first+own-end-at-once | 50/50 | ACT pid true killed false code null sig null conn true chan true; disconnect; exit 5 null; close 5 null | ACT pid ESRCH killed false code null sig null conn true chan true; disconnect; exit 5 null; close 5 null
fork helper imm kill | own-end-at-once | 50/50 | ACT true killed true; disconnect; exit null SIGTERM; close null SIGTERM | ACT true killed true; disconnect; exit 5 null; close 5 null
fork helper imm pidkill | pid-gone-first+own-end-at-once | 50/50 | ACT true; disconnect; exit null SIGTERM; close null SIGTERM | ACT ESRCH; disconnect; exit 5 null; close 5 null
fork helper imm dispose | no-dispose | 50/50 | ACT undefined; disconnect; exit null SIGTERM; close null SIGTERM | ACT threw TypeError; disconnect; exit 5 null; close 5 null
fork helper imm disconnect | disconnect-close | 50/50 | ACT undefined; disconnect; exit 5 null; NO-CLOSE | ACT undefined; disconnect; exit 5 null; close 5 null
fork helper imm wsmall | dead-stdin | 50/50 | ACT true; cb ok; disconnect; exit 5 null; close 5 null | ACT false; cb EPIPE; stdin EPIPE; disconnect; exit 5 null; close 5 null
fork helper imm wbig | dead-stdin | 50/50 | ACT false; disconnect; cb EPIPE; stdin EPIPE; exit 5 null; close 5 null | ACT false; cb EPIPE; stdin EPIPE; disconnect; exit 5 null; close 5 null
fork helper imm end | dead-stdin | 50/50 | ACT ended; cb ok; disconnect; exit 5 null; close 5 null | ACT ended; cb EPIPE; stdin EPIPE; disconnect; exit 5 null; close 5 null
fork helper imm streams | output-ends | 27/50, main's 0/50 | ACT -; disconnect; stderr-end; stdout-end; stdout-close; stderr-close; exit 5 null; close 5 null; stdin-close | stdout-end; stderr-end; stdout-close; stderr-close; ACT -; disconnect; exit 5 null; stdin-close; close 5 null
fork helper exit read | pid-gone-first+own-end-at-once+own-end-order | 33/50, main's 11/50 | ACT pid true killed false code null sig null conn true chan true; disconnect; exit 5 null; close 5 null | disconnect; ACT pid ESRCH killed false code null sig null conn false chan false; exit 5 null; close 5 null
fork helper exit kill | own-end-order | 33/50, main's 2/50 | ACT true killed true; disconnect; exit 5 null; close 5 null | disconnect; ACT true killed true; exit 5 null; close 5 null
fork helper exit kill0 | own-end-order | 41/50, main's 3/50 | ACT true; disconnect; exit 5 null; close 5 null | disconnect; ACT true; exit 5 null; close 5 null
fork helper exit pidkill | pid-gone-first+own-end-order | 41/50, main's 3/50 | ACT true; disconnect; exit 5 null; close 5 null | disconnect; ACT ESRCH; exit 5 null; close 5 null
fork helper exit dispose | no-dispose+own-end-order | 40/50, main's 0/50 | ACT there; disconnect; exit 5 null; close 5 null | disconnect; ACT threw TypeError; exit 5 null; close 5 null
fork helper exit send | dead-ipc+own-end-order | 44/50, main's 5/50 | ACT true; cb ok; disconnect; exit 5 null; close 5 null | disconnect; ACT false; cb ERR_IPC_CHANNEL_CLOSED; exit 5 null; close 5 null
fork helper exit disconnect | disconnect-close+own-end-order | 44/50, main's 4/50 | ACT undefined; disconnect; exit 5 null; NO-CLOSE | disconnect; error ERR_IPC_DISCONNECTED; ACT undefined; exit 5 null; close 5 null
fork helper exit wsmall | dead-stdin+own-end-order | 40/50, main's 7/50 | ACT true; cb ok; disconnect; exit 5 null; close 5 null | disconnect; ACT false; cb EPIPE; stdin EPIPE; exit 5 null; close 5 null
fork helper exit wbig | own-end-order | 31/50, main's 11/50 | ACT false; disconnect; cb EPIPE; stdin EPIPE; exit 5 null; close 5 null | disconnect; ACT false; cb EPIPE; stdin EPIPE; exit 5 null; close 5 null
fork helper exit end | dead-stdin+own-end-order | 35/50, main's 9/50 | ACT ended; cb ok; disconnect; exit 5 null; close 5 null | disconnect; ACT ended; cb EPIPE; stdin EPIPE; exit 5 null; close 5 null
fork helper exit refs | own-end-order | 37/50, main's 7/50 | ACT undefined undefined; disconnect; exit 5 null; close 5 null | disconnect; ACT undefined undefined; exit 5 null; close 5 null
fork helper exit streams | output-ends+own-end-order | 24/50, main's 0/50 | ACT -; disconnect; stderr-end; stdout-end; stdout-close; stderr-close; exit 5 null; close 5 null; stdin-close | stdout-end; stderr-end; stdout-close; stderr-close; disconnect; ACT -; exit 5 null; stdin-close; close 5 null
fork helper after dispose | no-dispose | 50/50 | disconnect; exit 5 null; close 5 null; ACT there | disconnect; exit 5 null; close 5 null; ACT threw TypeError
fork helper after streams | output-ends | 26/50, main's 0/50 | disconnect; stderr-end; stdout-end; stdout-close; stderr-close; exit 5 null; close 5 null; stdin-close; ACT - | stdout-end; stderr-end; stdout-close; stderr-close; disconnect; exit 5 null; stdin-close; close 5 null; ACT -
members spawn not in the table | members | 50/50 |  | handle,ownerProcess,ownerBootstrap,inboundIpc,finishIpc,emitToOwner,cwd
members fork not in the table | members | 50/50 |  | handle,ownerProcess,ownerBootstrap,inboundIpc,finishIpc,emitToOwner,cwd
members loop unref | heard-at-once | 45/50, main's 5/50 | end | heard end
`;

/** Cell → the answer rifty must give: Node's majority (`race`) or `main`'s (a known difference). */
const DECLARED: ReadonlyMap<string, string> = new Map(
  ROWS.trim()
    .split('\n')
    .map((line) => {
      const [cell = '', , , node = '', main] = line.split(' | ');
      return [cell, main ?? node];
    }),
);

/** `nodeDeclared` of the case whose cells `owns` matches: Node's stdout as rifty must give it. */
export function declared(owns: RegExp): (oracle: string) => string {
  return (oracle) => {
    const seen = new Set<string>();
    const out = oracle.replace(/^(.+?) => .*$/gm, (line, cell: string) => {
      const answer = DECLARED.get(cell);
      if (answer === undefined) return line.replace(/(exit \S+ \S+); disconnect/, 'disconnect; $1');
      seen.add(cell);
      return `${cell} => ${answer}`;
    });
    const lost = [...DECLARED.keys()].filter((cell) => owns.test(cell) && !seen.has(cell));
    if (lost.length > 0) throw new Error(`declared cells Node did not print: ${lost.join(', ')}`);
    return out;
  };
}
