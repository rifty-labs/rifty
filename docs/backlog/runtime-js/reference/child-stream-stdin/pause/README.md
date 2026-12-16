# Pausing stdin with a writer still open

[192 observations](results.tsv) on Linux Node 24.16.0, main a6af0e88f and
#814. Each cell gives the exit status or `held`, then events in order.
Byte values are hex. `data` and `iter` can observe the same chunk.
`null` is a read that returned no chunk. A parent kills a child still
alive 650 ms after its first output. A held reader is often correct.
Node itself stayed alive in 33 of 96 cases.

| Route | Exit or hold matches Node | Bytes and exit match | Entire cell matches |
| --- | ---: | ---: | ---: |
| Workbench Worker | 96/96 | 96/96 | 83/96 |
| Same-realm child | 90/96 | 68/96 | 47/96 |

Main had no exact cells. No case that worked on main lost Node's bytes
or exit behavior. The 13 Worker differences involve when a closed pipe
reports pause, resume, EOF, close or iteration. All six same-realm exit
differences involve an open writer with data. Three keep the child alive
and three let it exit early. All six encountered TypeError on main.
In-process reads can return buffered bytes immediately.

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
- Follow pause with no action, resume, read or async iteration.

The blocking tests cover pending resume, pause scheduled from a data
handler and bytes waiting before a microtask pause or `read(2)` in
`child_process-inherit-stdin.test.ts` and `same-realm-stdin-pause.case.ts`.
