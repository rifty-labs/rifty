---
area: toolchain-build
status: draft
title: no-COI node-file parity starts every live-Node oracle at once, the COI twin one by one
created: 2027-01-02
why: 'A row whose verdict reads live Node is judged against a Node that ran beside 580 others on the lane runner; Node-side races were seen on this test (#2348), and how concurrency changes them is measured only in part'
sources: ['#2348', '#2084', '#2078', '#2358', 'G89 (manager of fixes 4, 2027-01-02): record only, user decision «не чинить и запишем только»', docs/backlog/toolchain-build/reference/node-file-oracles-at-once/output.txt]
code: [tests/no-coi/node-file-parity.spec.ts, tests/browser-unit/node-file-parity.spec.ts, tests/browser-unit/fixtures/node-file-programs.ts, tests/browser-unit/fixtures/node-file-pins.json]
---

## Context

Finding, record only (no fix asked).

- no-COI, `tests/no-coi/node-file-parity.spec.ts`: `await Promise.all(programs.map(runNodeFileOracle))` — 581
  `node` processes at once, each in its own temp dir; the page starts after all of them. The oracle load never
  overlaps rifty's run: only Node's outputs and the lane's time depend on it.
- COI, `tests/browser-unit/node-file-parity.spec.ts`: `for … await runNodeFileOracle` — one at a time, within a
  page of at most 60 programs (`PAGE_PROGRAMS`).
- Both came with one commit (`0cce38e1a0`, 2026-11-22); the reason for the difference is recorded nowhere (ADR-0571,
  the epic, traps).

What of live Node the verdict reads (`nodeFileVerdict`; the spec's 581 programs on main `4fa6782312`, `counts.mts`):
440 pinned `"node"` (equality), 140 exact pins («pinned row equals Node — pin it `node`», except a row with
`nodeInvariant`: it returns before that clause), 1 `host-delay-order`; besides, 50 carry `nodeStdout` (Node vs its
recorded line) and 2 `nodeInvariant`. A `"node"` row is red on an
odd Node line, an exact pin red when Node happens to print it. A false green needs rifty to equal a rare Node outcome; this probe runs no rifty
and cannot see that.

Incidents on this test: #2348 (row `fs-rm-recursive-watch`, live Node's line; measured there under `CPUQuota=30%`,
40 at a time),
#2084 (row `net-end-then-close`, live Node's line, seen on a loaded dev machine), #2078 (row `net-raw-close-order`,
there the differing line is rifty's). No cause beyond those issues is claimed here.

## Measured

Probe, not a lane test: `reference/node-file-oracles-at-once/oracles.mts` runs the spec's program list through the
spec's `runNodeFileOracle`, at most N at once, R rounds; `verdicts.mts` judges each measured Node outcome with the
real `nodeFileVerdict` (rifty's side: its exact pin, else the row's modal Node outcome). Commands, raw lines and
machine: `reference/node-file-oracles-at-once/output.txt`. 2027-01-02, WSL2 Ubuntu, 20 CPUs, Node v24.16.0, oracles run on tree `453ca8a6cb`
(main `080cf6650b` + #2358), judged with the pins of main `4fa6782312`. `fs-rm-recursive-watch` is left out of every number (its case and
pin change in #2358).
The review of this record (#2360) ran `counts.mts` again, not `oracles.mts` or `verdicts.mts`. `verdicts.mts` needs the `<out.json>` files of
`oracles.mts` (`cell-quiet-N0.json`, `cell-quiet-N16.json`, `cell-quiet-N8.json`, `cell-quiet-N4.json`,
`estimate-ci-N0.json`); they are not committed.

| condition | N | R | oracle phase, median s | rows > 1 outcome | same, pid in warnings aside | rows red by Node | rounds an exact pin equals Node |
|---|---|---|---|---|---|---|---|
| no limit, 20 CPUs | all (spec today) | 5 | 6.4 | 2 | 0 | 0 | 0 |
| no limit, 20 CPUs | 16 | 5 | 7.0 | 2 | 0 | 0 | 0 |
| no limit, 20 CPUs | 8 | 5 | 8.3 | 2 | 0 | 0 | 0 |
| no limit, 20 CPUs | 4 | 5 | 12.4 | 2 | 0 | 0 | 0 |
| no limit, 20 CPUs | 1 (as COI) | — | not measured | | | | |
| 4 CPUs (`taskset -c 0-3`) | all | 1 | 7.5 | — (R = 1) | — (R = 1) | 0 | 0 |
| 4 CPUs (`taskset -c 0-3`) | 16, 8, 4, 1 | — | not measured | | | | |
| 4 CPUs + `CPUQuota=30%` | any | — | not measured | | | | |

The two rows with > 1 outcome (`esm-wasm-import-gap`, `rejection-store-of-one-error-late`) differ only by the pid
in Node's warning lines. The series stopped at 2027-01-02T04:33 for another series on the machine; the empty cells
were not run; one round is no rate. The CI job runs on `ubuntu-24.04` (`.github/workflows/ci.yml`); its CPU count
is not recorded here. Run 53212504827, `no-coi-chromium (4)` (`output.txt`), #2348's red: `✘  357 [chromium] ›
tests/no-coi/node-file-parity.spec.ts:37:1 › node <file> matches Node (no-COI SDK) (2.0m)`.

## What can be done

Options, each with its cost as measured; none is chosen here.

- Keep all at once: lane time as today; no race seen in the measured cells; #2348's race was measured at 40 at a
  time under `CPUQuota=30%`, how N changes its rate is not measured.
- Cap N at 16 / 8 / 4: oracle phase, median, 7.0 / 8.3 / 12.4 s against 6.4 s all at once (no limit, 20 CPUs); on
  4 CPUs not measured; effect on Node-side races: not measured.
- One by one (N = 1, as COI): not measured; effect on Node-side races: not measured.
- Leave the oracle alone, fix each racing row where it races (as #2358): cost per row, not in the table;
  #2358's: the row moves to an exact pin + `nodeInvariant`, its mutant «watchFile never reports the removal» reds
  by the 900 s test timeout.
