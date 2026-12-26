# components — Playground UI surfaces

Solid rendering of one visible surface each (tree, tabs, editor, terminal,
preview, dialogs, status), plus the state or core only that surface uses
(`*-core.ts`, `editor-tab-state.ts`, `terminal-*.ts`).

Belongs here: what a surface shows and how it answers input. Doesn't: state or
browser adapters several surfaces share (→ `../glue`); composition of the app and
project session lifecycle (→ `../adapters`); Workbench protocol
(→ `@riftydev/workbench`).

Eager vs lazy: `EditorPane` (tab strip) loads with the app, `EditorHost` (Monaco)
is its own chunk. Nothing eager may import `EditorHost` or `editor-host-core`
statically.
