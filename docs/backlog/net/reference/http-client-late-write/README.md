# A request's writes told done: Node, main, three tries

For `../../http-client-write-callback-of-a-corked-turn.md`. Node v24.16.0 on Linux 7.0, Chromium (browser-unit lane, COI
Workbench), 2027-01-01; main is `ae4f25fcf5`, `early-answer.cjs` and the small scripts also `fa23b9ac65`, the same. Each script prints
a line per row. Node gives the same in 3 runs but for 55 of the 3474 rows of `orders.cjs` and 2 of the 72 of `pool.cjs`; `compare.py`
and the numbers below count only the rows that stay. The Node host of the parity runner cannot tell a tick from a task: run the scripts in Chromium.

```sh
here=docs/backlog/net/reference/http-client-late-write      # from the root
node $here/orders.cjs > node.1                              # three times
cp $here/chromium.probe.ts tests/browser-unit/late-write.spec.ts
PROBE_DIR=$here PROBE_OUT=/tmp/out PROBE_FILES='orders.cjs,sizes.cjs' pnpm test:browser-unit late-write.spec.ts
python3 $here/compare.py node.1 node.2 node.3 main branch   # main, branch: /tmp/out/orders.1.txt of each tree
```

| script | rows |
|---|---|
| `early-answer.cjs` | an early 413: connection × server × request ended or not × late call × from where × busy × listener (1280) |
| `orders.cjs` | order of `finish`, callbacks, `drain`, the answer's events, `close`: agent × framing × moment × server × 51 programs |
| `sizes.cjs` | body of 0 to 8 MB × when it is written × server reads or not × late call |
| `kept-alive.cjs` | servers, agents, starts and moments of `end()` around an answer that keeps its connection, or does not |
| `write-untold.cjs` | a `write(cb)` as the answer comes, from a tick, a promise job, a tick a job queued |
| `writes-after.cjs`, `writes-before.cjs` | the number of writes, after and before the answer |
| `connection-ends-answer.cjs`, `at-connect.cjs`, `stores.cjs`, `domains.cjs`, `pool.cjs`, `plain-write.cjs` | as named |

The tries are commits of PR #2257 (not merged), branch `t3/fix-c33-late-write-after-early-answer-keepalive`, each with the
spec `tests/browser-unit/http-early-answer-keep-alive.fault.spec.ts`:

| | told by a tick | programs broken: as Node on main, not there |
|---|---|---|
| `e657d7eb3f` | every `end()` on a connected socket | `stores.cjs` 9 rows, `domains.cjs` 12, `at-connect.cjs` 2, 5 MB or more of body the server has not taken, `connection-ends-answer.cjs` 6, `writes-after.cjs` 5, `writes-before.cjs` 6 |
| `2ee0bb2179` | `end()` after the answer's end, under 64 KiB sent | `domains.cjs` 3, `connection-ends-answer.cjs` 6, `writes-after.cjs` 5, `writes-before.cjs` 6 |
| `a1c35b461c` | the same, nothing written since the answer came, which says `keep-alive` and its length | `writes-before.cjs` 6, `write-untold.cjs` 3 (the callback never comes; on main it does, behind `'response'`, on Node ahead of it) |

Each brings all 360 rows of `early-answer.cjs` that differ on main to Node, and breaks none of its 1280. The last one breaks none
of `orders.cjs` (3419), `kept-alive.cjs` (2484), `sizes.cjs` (308), `stores.cjs` (108), `pool.cjs` (70), `domains.cjs` (48) either:
both programs that broke it came from reading the code, no matrix had them.
