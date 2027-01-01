---
area: npm-client
status: draft
title: Where a `file:` directory still differs from npm
created: 2026-12-29
why: Rare shapes of a linked directory are refused, or left as they are where npm changes them
sources: [docs/public/compat/package-tooling.md, "PR #2020 reviews"]
code: [packages/npm-client/src/installer.ts, packages/npm-client/src/install-scripts.ts, packages/npm-client/src/installed-tree-cleanup.ts]
---

## Context

Found in the reviews of PR #2020, against npm 11.21.3 on Node v24.16.0. None loses a file of the user's.

| Case | npm | rifty |
|---|---|---|
| The directory is not there, or has no `package.json` | exit 0, a link to nothing | `ENOENT`, exit 1 |
| Its `node_modules` has a package the lock does not have | the next `npm install` removes it, plain files too | it stays, and the directory may find another version than the lock's |
| It has a command a package has too | the package's; the next `npm install` gives it to the directory, `npm ci` back | the package's |
| `npm ci` whose script fails | `node_modules` stays with the links and commands made so far | gone |
| A lock names a package in another installer's store (`node_modules/.pnpm/…`), `npm ci` | the link is there, the package may not be | the same |
| The directory is called as a package rifty substitutes (`"esbuild": "file:libs/a"`) | installs | refused, `shadow recipe requires a resolved version` |
| `overrides` name a directory (`"leaf": "file:libs/l"`) | installs | refused, `npm-alias-target` |
| The user has the directory behind a link of their own, and it is no longer asked for | the packages below it go, unless edited | they stay |
| Its `node_modules`, or a package in it, is a link where a package has to go | a directory in its place | `npm-client.linked-directory`, nothing written |
| A dangling link in `node_modules` nobody asks for | goes | stays |
| `node_modules/.bin` is a link | installs | refused by the path |
| A package with a command nested below it becomes a member of `workspaces`, only `package.json` edited (measured 2026-12-31; with the lock changed too, or deleted, it installs) | installs | refused by the path of that command, exit 1, and again the next time: the link is made by then |
| A command of a package in its `node_modules` is gone, and no record of the tree rifty trusts (written in this session, or kept by an install stamp) names the package: `node_modules/.package-lock.json` deleted, of another session, of an install that was killed, or without it (measured 2026-12-31) | the package is put there anew, its scripts run again | only the missing files and the launcher come back; the scripts run only where a file was missing, over what they changed before |
| Two packages in its `node_modules` have the same command, and it is gone (measured 2026-12-31; the project's own `node_modules` too) | both are put there anew, the scripts of both run | only the one the launcher runs |
| A linked directory inside another one | its packages are in the lock, not on disk | on disk too |
| It is optional and its script fails (PR #2279, 2027-01-01; `tests/no-coi/no-coi-optional-script-gap.spec.ts`, `a linked directory`) | the link goes, `node_modules/.package-lock.json` keeps the directory's entry | the link goes, the entry too |
| It is optional and a package it needs fails in its script, by a gap or by `exit 1` (PR #2279, 2027-01-01; the same spec, `a linked directory that needs`) | exit 0, the link stays, the files of the directory are deleted, the user's own too | they stay |
| Its scripts are not reviewed (`allowScripts`) | `npm warn` names them | no word |

Beside it, not of links: npm unpacks a tarball's `.gitignore` as `.npmignore` where the package has none.

## Next

The third row first: it can load another version without a word. The project's own `node_modules` has the same rule for what nobody asks for.
