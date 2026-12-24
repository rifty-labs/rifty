---
area: npm-client
status: draft
title: "`npm install <alias>` saves the alias as a plain range"
created: 2026-12-23
why: after the first named install the manifest names another package, one that may not exist or belong to somebody else
user_story: As a developer with `"other": "npm:pkg@^1.0.0"`, I want `npm install other` to refresh it and keep the alias, but today the next install asks the registry for `other`
sources: [PR #1166 review 2026-12-23, ADR-0527]
code: [packages/workbench/src/glue/npm-package-json.ts, packages/workbench/src/glue/npm-shell-command.ts]
---

## Context

npm 11.21.3, `dependencies: {"other": "npm:pkg@^1.0.0"}`, `pkg` 1.0.0 and 1.1.0, `npm install other`: npm
installs 1.1.0 and saves `npm:pkg@^1.1.0`. rifty installs the same version and saves `^1.1.0`; a second
`npm install other` fails with `Failed to fetch packument other: 404`, or installs a stranger's package of
that name. `installedSaveRange` reads the `npm:` value as a tag.

## Next

Keep `npm:<name>@` around the saved range. Rows against real npm: alias with a range, an exact version and
none, `-E`, each section, the second install.
