---
area: playground
status: draft
title: The editor opens `.mts` and `.cts` files as Plain text
created: 2027-01-01
why: "`languageForPath` maps `ts`/`tsx` and `js`/`cjs`/`mjs`/`jsx` but not `mts`/`cts`, so a `vite.config.mts` or a `.cts` module opens without TypeScript highlighting and the status bar says Plain text"
user_story: As a Playground user editing `vite.config.mts`, I want it shown as TypeScript, but today it opens as Plain text
sources: [docs/backlog/playground/reference/editor-language-mts-cts/probe.spec.ts]
code: [apps/playground/src/components/editor-host-core.ts, apps/playground/src/components/StatusBar.tsx, apps/playground/src/glue/file-tree.ts]
---

## Context

Finding. Playground e2e, Chromium (`chromium-light`), main `c0e637055e`, 2027-01-01: project-files starter, a new
shell terminal writes `export default 1;` to four files, each opened from the file tree; `.rf-status__language`:

| file | status bar |
|---|---|
| `vite.config.mts` | Plain text |
| `probe.cts` | Plain text |
| `probe.ts` | TypeScript |
| `probe.mjs` | JavaScript |

`languageForPath` (`editor-host-core.ts`) falls to `plaintext` for any extension it does not list; the model is
created with that language. Not exported; units cover it only through `.ts` (`editor-host-core.test.ts`), none
for `mts`/`cts`. Probe: `reference/editor-language-mts-cts/probe.spec.ts`
(copy into `tests/e2e/`).
Not `status-language-before-editor.md`: that label is wrong only until the editor shows the file.

Same gap, read from code on main `bbd24cd9be` (not run): `fileCategory` (`glue/file-tree.ts`) has no
`mts`/`cts` either, so the file-tree glyph (`FileGlyph.tsx`) and the tab badge (`EditorTabs.tsx`) of such a file
are the generic `file`, not `TS`; `mjs`/`cjs` get `JS`.

Repair size (estimate, not tried): `case 'mts'` and `case 'cts'` beside `ts` in both switches, plus a test.

## Next

Owner playground. Trigger: any edit to `languageForPath` or the editor's language mapping.
