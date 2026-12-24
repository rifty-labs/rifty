# builtins — Node builtin modules

One `node:<name>` builtin surface per file (`fs` split by concern: errors,
path, stats, streams, watch, sync-mirror). Behavior is parity-proven against
real Node; a missing feature throws `NotImplementedError('<module>.<feature>')`
+ compat-matrix row — never a stub. `loud-members.ts` holds ADR-0443's
named-loud members (linked/bound at load, every call throws) for their owners
(`fs`, `child_process`, `process`).

Belongs here: the observable surface of one Node builtin. Doesn't: module
loading/resolution (→ `../module-loader`), env/capability detection
(→ `../env`), cross-realm IPC (→ `../ipc`, `@riftydev/kernel`).

`groups/`: the builtins a worker entry lists (ADR-0616); one it leaves out it lists as its absence
group from `@riftydev/io` (ADR-0621). `index.ts` registers them all, for hosts
that list none; no worker code imports it. Code that runs without a group reaches it through
`../internal/group-hooks.ts`, never by import; where the group's absence must answer too, through an
io slot both fill (`readLinesInterface`, as `connectHttpTls`). Node's fetch globals are a part the entry hands in
(`fetch/`'s `nodeFetch` or io's `fetchAbsent`, ADR-0622); `fetch-globals.ts` installs it with what
every realm keeps.
