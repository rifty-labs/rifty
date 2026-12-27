---
area: npm-client
status: draft
title: "`npm install` sends the keys of `.npmrc` to a company's registry"
created: 2026-12-27
why: a registry that wants a login cannot be used; the install stops where npm would send one
user_story: As a developer of a company with a private registry, I want `npm install` to send the key my `.npmrc` has for it, but today it refuses by the key's name
sources: [docs/adr/npm-client/0685-packages-come-from-the-registry-of-npm-settings-no-key-passes-the-proxy.md, https://github.com/rifty-labs/rifty/pull/1712]
code: [packages/workbench/src/glue/npm-registries.ts, tests/integration/npm-settings-table.parity.test.ts]
---

## Context

- Written and compared with npm on the branch `t3/npm-registry-keys` (54597fbd90), cut out of #1712: npm's
  `auth.js` picks the key, the direct client sends it, the registry proxy never gets one.
- The table already records which key npm sends; its rule for such rows is the refusal (`refusesKey`).

## Next

Take the sending from the branch, over what #1712 became: rows of the table compare the keys again.
Open there: a redirect to another port of the same host loses the key (npm keeps it), a key with a
character no header can carry.
