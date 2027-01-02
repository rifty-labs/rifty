---
area: npm-client
status: draft
title: A 401 for the tarball of an `npm:` alias ends with the bare status, without the reason rifty gives elsewhere
created: 2027-01-02
why: "`npm: install failed: Failed to fetch tarball <address>: 401` does not say that no key went there, which rifty says for a 401 of a registry of its own"
sources: [docs/backlog/npm-client/reference/install-progress-lines/probe.mts, docs/backlog/npm-client/reference/install-progress-lines/main.txt]
code: [packages/workbench/src/glue/npm-registries.ts]
---

## Context

Review of #2284 (D14), the row "an alias: its tarball is not of the scope" of
`tests/integration/npm-registry-settings.parity.test.ts`; the row compares exit codes and files, not the text.

`pnpm exec tsx docs/backlog/npm-client/reference/install-progress-lines/probe.mts 30`, `main` a2e57ba5bf, 2027-01-02, Node
v24.16.0, npm 11.21.3; rifty's `npm` shell command in Node (`npm-beside-rifty.ts`, COI and no-COI tiers the same, not a
browser). `main.txt`, rows `3`. A registry of its own for `@acme`, every request without its key answered 401; the key in
`.npmrc` is for `<own>/npm/`; the lock has the tarball at `<own>/old/…`. `npm ci` (`no key` in npm's line is the body of
the registry's answer):

| `package.json` | npm | rifty |
|---|---|---|
| `"foo": "npm:@acme/secret@1.0.0"` | exit 1, `npm error 401 Unauthorized - GET <own>/old/@acme/secret/-/secret-1.0.0.tgz - no key` | exit 1, `npm: install failed: Failed to fetch tarball <own>/old/@acme/secret/-/secret-1.0.0.tgz: 401` |
| `"@acme/secret": "1.0.0"` | exit 0 | exit 0 |

For a 401 or 403 of a registry of its own, with no key sent, rifty adds `there is no key for <registry>` (`explained` in
`npm-registries.ts`; the row "a key of the scope in the path" of the same test expects it). The alias's tarball gets the
bare status.

Dedup: `npm-messages-show-address-password.md` is of a password in rifty's texts; `named-install-drops-alias.md` of the
alias in `package.json`. Neither names this message.

## Next

Owner npm-client. Trigger: a project with an alias of a package of a keyed registry.
