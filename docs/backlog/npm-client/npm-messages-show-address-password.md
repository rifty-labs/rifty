---
area: npm-client
status: draft
title: "rifty's own messages of `npm` show a password or a token where npm hides it"
created: 2026-12-31
why: npm prints `https://demo:***@…`; rifty's texts put the address where npm's `redactLog` does not know it, or go past it
user_story: As a developer who installs from an address with a login, I want the terminal to hide the password as npm does, but today a refusal shows it
sources: [docs/public/compat/package-tooling.md, "PR #2214 reviews"]
code: [packages/workbench/src/glue/npm-log.ts, packages/workbench/src/glue/npm-install-report.ts, packages/workbench/src/glue/npm-package-json.ts, packages/workbench/src/glue/npm-shell-command.ts, packages/npm-client/src/installer-request.ts, packages/npm-client/src/ideal-tree.ts, packages/npm-client/src/npm-alias.ts, packages/workbench/src/workers/no-coi-command-installs.ts, packages/workbench/src/workers/owner-package-state.ts]
---

## Context

npm 11.21.3 beside rifty (`npmBesideRifty`, tier `coi`), nothing listening at `H` = `127.0.0.1:1`:

| Command | npm | rifty |
|---|---|---|
| `npm install`, `"a":"https://demo:example@H/a.tgz"` | `request to https://demo:***@H/a.tgz failed` | `npm: install failed: … (a@https://demo:example@H/a.tgz is outside …)` |
| `npm install a@git+https://demo:example@H/r.git` | `ls-remote https://demo:***@H/r.git` | the same refusal, with the password |
| `npm install a@HTTPS://demo:example@H/a.tgz` | `request to https://demo:***@H/a.tgz failed` | with the password twice: `npm: installing a@HTTPS://…` too |
| `npm install a@ssh://demo:example@H/r` | `Unsupported URL Type "ssh:": ssh://demo:***@H/r` | the same twice |
| `npm install https://demo:exa=mple@H/a.tgz` | `request to https://demo:***@H/a.tgz failed` | the refusal, with the password |
| `npm uninstall <npm token>@1.0.0` | `npm rm npm_***` | `npm rm <the token>` |
| `npm help https://demo:example@H/a` | `No matches in help for: https://demo:***@H/a` | `npm.help.topic (https://demo:example@H/a help is …)` |

Two causes. No refusal goes through `npmLog`, which redacts: `reportInstallError` writes to `ctx.stderr`; without COI
`createNoCoiCommandInstalls` throws and the shell prints (run in Node, no browser); so do `npm uninstall` and `npm help`.
Hence the `ssh://` of the table, a word of its own in the refusal, shows its password too. The line `$ npm install a@https://…` of a first install shows the password as well: seen of `npmLog`
given that line, not of an install.

And the texts: `redactLog` knows an address only as a whole word between blanks and `=`, its scheme in small letters. npm's messages
hold a normalized address so; rifty's hold what was typed, stuck to a name, `npm:` or a bracket.

Tried in #2214 and taken out after three rounds of review: `npmLog.refusal`, and one constructor of the refusals that
sets the address apart (8514644050). Each round found one more form: stuck to a name, then to `npm:` or a bracket, then
the scheme in capitals, a second address of an override, the line `npm: installing …`.

Dedup: `shell/git-push-hint-shows-login` is git's; no npm-client item, traps or §Declined concepts row matches.

## Question

Do rifty's refusals name the address at all, or only the package and the kind (`http-tarball`, `git`)? Without it there
is nothing to hide; with it, each refusal has to go through `npmLog` and hold it as `redactLog` knows it: normalized, a
word of its own.
