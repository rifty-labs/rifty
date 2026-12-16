# Pausing stdin with a writer still open

[336 observations](results.tsv) on Linux Node 24.16.0, main 3c00337aa and
#814. Each cell gives exit status or `held`, then events in order. The table
omits the initial `start` marker that starts the parent's 650 ms deadline.
Byte values are hex. A data event and a read or iterator can observe the same
chunk. `null` is a read that returned no chunk. Node stayed alive in 45 of 168
cases per route.

| Route | Exit or hold matches Node | Bytes and exit match | Entire cell matches |
| --- | ---: | ---: | ---: |
| Workbench Worker | 167/168 | 161/168 | 154/168 |
| Same-realm child | 159/168 | 116/168 | 83/168 |

The one Worker exit difference has a writer left open after sending
`abc`. Pausing in the data handler without a readable listener releases
the Worker as on main. Node waits on a pipe. A `readable` subscription
keeps the pipe live, including when its handler calls `read()` only once
per event. The six byte differences are the immediate cases below.

Same-realm children still read buffered bytes synchronously. All nine exit
differences have an open writer with data. Main reported a TypeError on
all nine. Six now hold where Node exits and three exit where Node holds.

## Immediate pause

With queued bytes, Node delivered data before the immediate from the
main script and from a timer. Inside an fs callback Node paused first.
The Worker always paused first. See [phase order](../../../loop-phase-of-current-turn.md#stdin-and-an-immediate-pause).
The six main-script cases are `open-data` and `closed` with none, read or
iteration. Main delivered bytes in all six but threw on read and iteration.

[42 follow-ups](origins.tsv) include two more origins and 18 checks of
fd 0 after pause across all three origins. In each check the Worker read
`616263` once from fd 0 and exited 0. Use `node parent.cjs io-immediate`
or `timer-immediate` for the additional origins. Append `verify` for the
descriptor check, also available for `immediate`.

## Inherited input

[12 handoffs](inherit.tsv) run the [browser fixture](../../../../../../tests/browser-unit/fixtures/stdin-ownership.cjs)
as a file program. A middle child pauses before the first turn or upon
receiving `P`, either in the data handler or on its next tick. A leaf
inherits fd 0 via spawnSync or spawn. Its writer sends `abc` and stays open
or ends. `code` is the leaf exit, `buffered` the middle child's remaining
bytes and `exit` the middle exit. A null exit means the driver killed it at
seven seconds. Main had no readableLength.

On main and #814 every leaf got `abc` once and both processes exited 0.
On Node a pause inside data allows a refill. With an open writer the middle
could stay alive. In the asynchronous EOF case the middle buffered all
three bytes before the leaf could read. The test checks the Workbench
order with no duplicate or leftover bytes. A parent actively consuming
alongside an async inheritor can still receive the same input as its child.

## Terminal input

The tables use pipes and redirects. A terminal has no equivalent of a
preclosed writer, and Workbench advertises non-TTY stdin even for terminal
commands. Test it separately with one answer, no EOF, and no second key.

Linux Node 24.16.0 on a PTY exited in all nine runs (three per direct
program, 3–6 ms after the answer). Workbench exited in all five cases on
main and #814. Suppressing the automatic refill during a pause in a data handler
lets all five exit. Removing that check held all five after printing
the answer. The pipe threshold remains 65,536. Setting it to zero as for
a terminal truncated a single-read listener at 65,536 of 65,539 bytes. [Browser tests](../../../../../../tests/browser-unit/fs-stdio-fds.spec.ts)
cover pause on first data, readline close on line or question, and the
question inside sh and an inherited Node child. They also check that
destroy leaves fd 0 usable and retained chunks have independent stores.

## Reproduction

Run `node parent.cjs` beside [probe.cjs](probe.cjs) or pass one moment
as the first argument to [parent.cjs](parent.cjs). Use the same two files
in a Workbench ephemeral project, one fresh page per moment. For the
in-process fallback use the parity runner with `patchesSharedRealm`,
empty stdin, a file child and the parent source as entry with the moment
substituted for `process.argv[2]`.

- `open` has no data. `open-data` writes `abc`. `closed` ends with `abc`.
- `now`, `microtask`, `tick` and `immediate` pause after subscribing to data,
  either immediately or via the named scheduler. `data` pauses inside the
  callback and `data-tick` schedules it from there via `process.nextTick`.
  With no data neither callback fires.
- `readable` and `read2` pause after listener registration and `read(2)`.
- The suffixes `-m`, `-tm` and `-mtm` schedule one to three hops after
  resume or read(2). Each `m` queues a microtask and `t` uses nextTick.
- Follow pause with no action, resume, read or async iteration.
