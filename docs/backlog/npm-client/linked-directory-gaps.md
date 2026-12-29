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
| It is inside another `node_modules` (`file:vendor/node_modules/x`) | installs | refused |
| Its `node_modules` has a package the lock does not have | the next `npm install` removes it, plain files too | it stays, and the directory may find another version than the lock's |
| It has a command a package has too | the package's; the next `npm install` gives it to the directory, `npm ci` back | the package's |
| `npm ci` whose script fails | `node_modules` stays with the links and commands made so far | gone |
| Its scripts are not reviewed (`allowScripts`) | `npm warn` names them | no word |

Beside it, not of links: npm unpacks a tarball's `.gitignore` as `.npmignore` where the package has none.

## Next

The third row first: it can load another version without a word. The project's own `node_modules` has the same rule for what nobody asks for.
