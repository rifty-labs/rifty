---
area: runtime-js
status: draft
title: "`process.versions` lacks Node's dependency keys, so `ssh2`'s install script throws on `versions.openssl`"
created: 2026-12-23
why: "`process.versions` has four keys (`node`, `v8`, `zlib`, `rifty`); `ssh2@1.17.0` `install.js` parses `process.versions.openssl` and dies with a TypeError where Node's exits 0"
user_story: As a developer installing `ssh2`, I want its install script to finish without the optional native binding as it does in Node without a compiler, but today it throws before it tries
sources: [docs/backlog/npm-client/reference/install-script-cases.md, ADR-0345, ADR-0026]
code: [packages/runtime-js/src/builtins/machine-identity.ts]
---

## Context

`ssh2@1.17.0/install.js:10`:

```js
`--real_openssl_major=${/^\d+/.exec(process.versions.openssl)[0]}`,
```

`/^\d+/.exec(undefined)` is `null`. Probe 2026-12-23, `npm install --ignore-scripts
ssh2@1`, then `npm run install` in `node_modules/ssh2`:

```
rifty (Workbench terminal, COI): exit 1, TypeError: Cannot read properties of null (reading '0')  install.js:10:64
node v24.16.0:                   exit 0, builds the optional binding
```

`Object.keys(process.versions)`: rifty 4, Node 24.16.0 29 (`openssl` `'3.5.6'`,
also `uv`, `modules`, `napi`, `undici`, …).

Next wall, same script: `spawnSync('node-gyp', args, { shell: true, encoding: 'utf8' })`,
a named `NotImplementedError` today (`runtime-js/child-process-sync-ceiling-reasons`).
The script needs both.

## Question

Which keys to answer, and with what: rifty has no OpenSSL, so `openssl: '3.5.6'` is
a claim about a library that is not there (ADR-0345 correction 2026-12-23 gives such
libraries no key), while an absent key is a TypeError in code that never uses OpenSSL.
Parity-first either way.
