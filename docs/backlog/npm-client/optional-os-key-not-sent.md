---
area: npm-client
status: draft
title: An optional package whose `os` fits Linux is left out and the terminal does not say so when it needs a package refused for a key that was not sent
created: 2027-01-01
why: exit 0, the lock is written, the package is absent, and only the host console says so, naming its `os`; without an `os` field the same package gives a warning, and `npm install <name>` fails naming the key
user_story: As a developer with a private package on npmjs.org, I want `npm install <optional package>` to say that it could not be installed, but today it ends with exit code 0 and names neither the package nor the key
sources: [docs/backlog/npm-client/reference/optional-os-key-not-sent/probe.mts, docs/backlog/npm-client/reference/optional-os-key-not-sent/rows.parity.test.ts, docs/backlog/npm-client/reference/optional-os-key-not-sent/inst-d13.mts, docs/public/compat/package-tooling.md]
code: [packages/npm-client/src/install-packages.ts, packages/npm-client/src/project-tree.ts]
---

## Context

Audit D13, 2026-12-29, S4. Three things at once: an optional package with `os` that fits Linux, a package it needs whose
metadata the registry does not give without a key, and that key in `.npmrc`. Rifty does not send a key through the
registry proxy: a declared ceiling (ADR-0685; `docs/public/compat/package-tooling.md`, "Registries and keys"). That row
says an optional package is left out with an `npm warn` and one named in the command fails it. Not so here.

Runs below: `main` 30df356868, 2027-01-01, Node v24.16.0, Linux x64, npm 11.21.3, `pnpm exec tsx
docs/backlog/npm-client/reference/optional-os-key-not-sent/probe.mts`. The closed package answers 404 without the key.
Rifty: the same on both tiers. "Key named" = `npm warn` in the terminal for `npm install`, exit 1 for
`npm install <name>`.

| The optional package | npm, key | npm, no key | rifty, `npm install` | rifty, `npm install <name>` |
|---|---|---|---|---|
| no `os` | 0, there | 0, absent | 0, absent, key named | 1, key named |
| `os: ["linux"]` | 0, there | 0, absent | 0, absent, key not named | 0, absent, key not named |
| `os: ["!win32"]` | 0, there | 0, absent | 0, absent, key not named | 0, absent, key not named |
| `os: ["win32"]` | 0, absent | 0, absent | 0, absent, key not named | 0, absent, key not named |

npm gives the same for both commands. In the second row rifty's terminal ends with `npm: installed 0 package(s)`, and
its host console has `npm: skipped optional dependency linux@1.0.0 (os: ["linux"])`.

`omissionOf` (`packages/npm-client/src/install-packages.ts`) stops at any `os` of a left out package that has no
error of its own, and does not look at what it needs.

- `rows.parity.test.ts`: the middle two rows as tests, 4 of 4 red on `main`. In no lane; how to run it is in the file.
- `inst-d13.mts`: `install()` alone, without the shell and npm; the registry is a stand-in.

## Tried

Kept on the branch `t3/d13-kept-aside` (33721454b8), not merged: whether a package is of this platform is decided by
npm's own check, and the reason is worked out from what is missing. By the same probe with that branch's
`packages/npm-client/src`, the middle two rows name the key for both commands. Three other inputs got worse,
`npm install <name>`:

| The optional package needs the closed one, and | npm, key | `main` | the attempt |
|---|---|---|---|
| no `os`; a package from a registry without CORS | 0, there | 1, key named | 0, absent, key not named |
| `os: ["linux"]`; a package of `os: ["win32"], cpu: ["x64"]` | 0, absent | 0, absent | 1, key named |
| no `os`; `y` by the address of its archive, while another optional package needs `y@^99.0.0` | 0, there | 1, key named | 0, absent, key not named |

The registry without CORS is a local one that cuts off the requests of `fetch`; not run in a browser.

Dedup: no item, trap or declined concept names a key that was not sent or `omissionOf` (grep over `docs/backlog`,
`docs/process/traps.md`, `docs/adr/README.md`).

## Next

Owner npm-client. Trigger: a project with an optional package of this shape.
