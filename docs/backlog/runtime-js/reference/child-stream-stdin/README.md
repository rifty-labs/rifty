# Stdin on Linux Node 24.16.0, main fe5552979 and #814

[315 observations](results.tsv), 2026-12-16. Each cell lists events in order,
`b=` with hex bytes (`null` for no immediate read), errors or launch refusals.
`-` means no output. Top-level commands all exited 0. Nested launches include
the child's exit code and signal. `timeout` marks a child still waiting after
3.5 s, killed by the driver. A file-fd refusal starts no child.

| Host | Exact on main | Exact on #814 | Timeouts main / #814 |
| --- | ---: | ---: | ---: |
| Workbench | 15 | 64 | 0 / 0 |
| SDK | 10 | 59 | 3 / 0 |
| Same-realm child | 0 | 26 | 22 / 0 |

Every exact row on main stayed exact. Against b2bafd7f0, refusing inherited
reads costs 11 exact same-realm rows. Three `unref` rows now match Node
(data, empty and inherit), taking the total from 34 to 26. The installed
handle delivers iterator bytes before EOF in ten more browser cases.
On Workbench and SDK, `read()` and `read(2)` on an empty pipe now
emit end and close as on Node. Ignored stdin also uses that pipe, where
Node's ignored fd emits neither. Main threw on both. A paused data
listener alone requests no bytes.
See [shared input](../../same-realm-child-process-object-shape.md#shared-input-in-a-same-realm-child)
for the competing readers that a single-reader comparison misses.

Byte delivery and event order are separate observations.
For example, a stream can close before the iterator reports completion.
The table includes file inputs where the host supplies bytes over a pipe,
the unsupported numeric fd launch and fd 0 reads in the same-realm fallback.

The [pause table](pause/README.md) also checks 336 cases with different
pause times and subsequent reads, including writers that stay open.

## Reproduction

Use [probe.cjs](probe.cjs) and [parent.cjs](parent.cjs) with `body` containing
`abc` plus LF and an empty file `empty`. Each operation is the third argument
to node (see the TSV). Workbench uses the browser-unit ephemeral owner,
SDK the no-COI project with service worker. Compare the same lines in sh.

```sh
echo abc | node probe.cjs "$op"
cat empty | node probe.cjs "$op"
node probe.cjs "$op" < body
node parent.cjs "$op" ignore
echo abc | node parent.cjs "$op" inherit
```

For the fallback use the parity runner with stdin `abc\n`, a fresh Worker per
case (`patchesSharedRealm`), the two files plus `body`, and the parent as entry
with `[op, mode]` for its arguments. Node runs
`echo abc | node parent.cjs "$op" "$mode"`. Each mode uses 21 fresh children.
The full sweep takes minutes. CI keeps paused iteration, hidden stdin,
descriptor reads and listener cleanup in the owning parity, browser and unit tests.
