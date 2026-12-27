---
area: playground
status: draft
title: A tree redraw drops the name field's undo history and splits an IME composition
created: 2026-12-27
why: Every change of the visible tree makes a new name field; the typed name, focus and caret carry over, the browser's own editing state does not
sources: [apps/playground/src/components/keep-typing.ts]
code: [apps/playground/src/components/FileExplorer.tsx, apps/playground/src/components/keep-typing.ts]
---

## Context

`FileExplorer.tsx` builds new `Row` objects on every refresh, so `<For>` recreates each row's DOM,
the rename field and a folder's create field included. `keep-typing.ts` restores focus, selection
and value. Lost with the old element, seen in Chromium (files created while a rename is typed):

- Undo: type `Z`, redraw, Ctrl+Z → the name still ends in `Z`.
- IME (CDP `Input.imeSetComposition`): `に` being composed after `ab`, redraw, the composition goes
  on and commits `日本` → `abに日本`, not `ab日本`: the unfinished text stays as typed.

The root create field stands outside `<For>`, is not recreated and has neither fault.
Reusing the unchanged `Row` objects does not suffice: Solid still detaches a kept row when files
appear on both sides of it (`file-explorer-name-input.spec.ts`, that row was red with it).

Also older than the redraw fix, seen in Chromium in review of #1812:

- An upload dropped while a name is typed disables the field; at its end the field keeps the name but
  not the focus, so what is typed next goes nowhere.
- `main.ts` replaced by a folder of that name between two polls: the edit goes by path alone, so Enter
  renames the folder (`ExplorerEditState.rowKind` is recorded, not compared).

## Challenge

challenge: 2026-12-27 — finding capture; no premise critic (README §Challenge)
