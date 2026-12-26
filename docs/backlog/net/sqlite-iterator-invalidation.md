---
area: net
status: draft
title: Reusing a SQLite statement can restart its suspended iterator
created: 2026-12-26
why: A guest that calls get() inside iteration can process the first row repeatedly.
sources: [ADR-0065, docs/public/compat/process.md]
code: [packages/net/src/sqlite/statement-sync.ts]
---

## Context

Found measuring column decoding. Run with `node probe.cjs` on Node v24.16.0 and in a rifty guest.

```js
const db = new (require('node:sqlite').DatabaseSync)(':memory:')
db.exec('CREATE TABLE t(a); INSERT INTO t VALUES(1), (2), (3)')
const s = db.prepare('SELECT * FROM t')
const rows = s.iterate()
rows.next()
s.get()
db.exec('ALTER TABLE t RENAME COLUMN a TO b')
try { console.log(JSON.stringify(rows.next().value)) } catch (e) { console.log(e.code) }
db.close()
```

Node printed `ERR_INVALID_STATE`. The real rifty DatabaseSync on the same host
(8a476f43f1, async engine) printed `{"b":1}`. `StatementSync.iterate` resumes on
the cursor reset by `get`. The node:sqlite compat row lacks this caveat.
No match for SQLite iterator invalidation in backlog, traps or declined ADRs.

## Next

Net owner, on nested StatementSync reuse. Pin invalidation against Node for
each entry point, including parameter getters that advance a suspended iterator.
