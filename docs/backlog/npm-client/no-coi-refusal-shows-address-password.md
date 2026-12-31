---
area: npm-client
status: draft
title: "Without COI the refusal of a dependency by its address shows the password in it"
created: 2026-12-31
why: npm hides it (`https://demo:***@…`), and so does rifty's npm elsewhere; here the error goes past `npmLog`
user_story: As a developer in a sandbox without cross-origin isolation, I want a refused `https://user:password@…` dependency to be named without its password, but today the terminal shows it
sources: [docs/public/compat/package-tooling.md, "PR #2214 review"]
code: [packages/workbench/src/workers/no-coi-command-installs.ts, packages/workbench/src/workers/npm-install-route.ts, packages/workbench/src/glue/npm-log.ts]
---

## Context

`package.json` with `"dependencies":{"a":"https://demo:example@127.0.0.1:1/a.tgz"}`, `npm install`, nothing listening.
npm 11.21.3: `npm error FetchError: request to https://demo:***@127.0.0.1:1/a.tgz failed, …`, exit 1.

`createNoCoiCommandInstalls` over the installer, in Node, no browser run (2026-12-31, tree 718e260dc8), exit 1:

```
npm: Not implemented: npm-client.dependency-spec.http-tarball (a: https://demo:example@127.0.0.1:1/a.tgz is outside registry semver/tag installs)
```

`npm install https://demo:example@127.0.0.1:1/a.tgz` shows it too. With COI both print `demo:***@`: there
`reportInstallError` writes the refusal through `npmLog`, which redacts. Here `install` throws on what `reportAsNpm`
does not know, and the shell prints the message. By reading the code: of an install a program started,
`npm-install-route.ts` prints it.

Dedup: `shell/git-push-hint-shows-login` is git's; no npm-client item, traps or §Declined concepts row matches.

## Question

Who prints it: this command, as with COI, or the host, which now gets a `NotImplementedError` with its `feature`?
