---
area: npm-client
status: draft
title: An optional package that needs, or is, a package of a registry without CORS, or what an optional directory needs of it, is left out and the terminal does not say so
created: 2027-01-02
why: npm installs it; rifty ends with exit 0, `@acme/closed` absent, and names the reason only in the console
user_story: As a developer whose optional package comes from a company registry that sends no CORS headers, I want `npm install` to tell me that it was left out, but today the terminal says nothing
sources: [docs/backlog/npm-client/reference/registry-without-cors-optional-silent/probe.mts, docs/backlog/npm-client/reference/registry-without-cors-optional-silent/main.txt, docs/backlog/npm-client/reference/registry-without-cors-optional-silent/terminal.spec.ts, docs/backlog/npm-client/reference/registry-without-cors-optional-silent/terminal.main.json, docs/public/compat/package-tooling.md]
code: [packages/npm-client/src/install-packages.ts, packages/workbench/src/glue/npm-registries.ts]
---

## Context

Audit follow-up D90 (review of #2259), S3. First seen with an optional `file:./local` and a key that was not sent; on
`main` that form now gets `npm warn optional … is left out: … the key … was not sent` (`npm install`) or fails naming the
key (`npm install ./local`): `main.txt`, rows "404 / 401 without a key", and `tests/integration/npm-key-not-sent.parity.test.ts`,
row "an optional directory needs it". What stays silent is a registry the page cannot read.

`@acme:registry=<a registry without CORS>`; `@acme/closed` is there. A page's request to it fails (compat "Registries and
keys": the registry has to allow CORS).

Node, `pnpm exec tsx docs/backlog/npm-client/reference/registry-without-cors-optional-silent/probe.mts`, `main` a2e57ba5bf,
2027-01-02, Node v24.16.0, npm 11.21.3: npm against rifty's `npm` shell command in Node (`npm-beside-rifty.ts`, COI and
no-COI tiers the same). The registry cuts off each request but npm's, as a browser makes the request fail. stderr only;
there / absent: `@acme/closed`.

| What needs `@acme/closed` | Command | npm | rifty |
|---|---|---|---|
| optional `file:./local` | `npm install`, `npm install ./local` | 0, there | 0, absent, stderr empty |
| optional `reg-opt` of the registry | `npm install`, `npm install reg-opt` | 0, there | 0, absent, stderr empty |
| the project, optional | `npm install` | 0, there | 0, absent, stderr empty |
| the project, optional | `npm install @acme/closed` | 0, there | 0, absent, stderr empty, package.json `"npm:null@*"` |
| the project, required | `npm install` | 0, there | 1, `npm: install failed: http://<port>/ is down, or does not let this page read it (CORS)` |

In each silent row the reason is a `console.warn` of the process: `optional dependency <what> of app could not be
installed: http://<port>/ is down, or does not let this page read it (CORS)`, `<what>`: `local@file:./local`
(`local@file:local` at `npm install ./local`), `reg-opt@1.0.0`, `@acme/closed@1.0.0`. Control, the registry answers 404 to
all and no key: npm too, `@acme/closed absent`, `stderr: nothing`.

Beside it, one install with both (`beside` rows of `main.txt`): an optional `@priv/secret` refused through the registry
proxy for a key that was not sent gets its `npm warn` on stderr, the optional `local` the console line alone. In the code:
`warnLeftOut` (`install-packages.ts`) gives `onWarning` a `KeyNotSentError` or an install-script refusal and
`console.warn` any other error.

Chromium, the Workbench terminal with COI: `terminal.spec.ts` (how to run it is in the file), `terminal.main.json`, `main`
a2e57ba5bf, 2027-01-02. The registry sends no `access-control-allow-origin` and answers 404. `npm install` and then
`npm install ./local`: exit 0, `local` there, `node_modules/@acme` absent; the terminal has the `npm warn` of
`@priv/secret` and no word of `@acme/closed`; the console of the owner's worker and of the page has the
`could not be installed … (CORS)` line. Not run: the Workbench's install at open, no-COI `toolchain.install`.

Dedup: `optional-os-key-not-sent.md` (a key that was not sent, with `os`; a registry without CORS only in a row of its
attempt, beside a key that was not sent), `optional-directory-chain-silent.md` (a directory behind a directory): neither
is this form.

## Next

Owner npm-client. Trigger: a project with an optional package of this shape.
