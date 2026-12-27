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

ssh2 2.0.0 has the same line, and rifty runs install scripts now, so `npm install` itself fails (2026-12-26,
Chromium COI Workbench at `d6eca04747`): `npm error command sh -c node install.js`, the same TypeError,
exit 1. Node v24.16.0: exit 0. `npm install --ignore-scripts` gets past it.

Next wall, same script: `spawnSync('node-gyp', args, { shell: true, encoding: 'utf8' })`: status 127,
there is no node-gyp here. Node's own answer on a machine without it.

## Question

Which keys to answer, and with what. `openssl: '3.5.6'` is true where `node-crypto.wasm` loads
(browser hosts, the Node-hosted runtime: that is Node 24.16.0's own OpenSSL, ADR-0630) and false in
the isolate guest, while one constant answers for every host (ADR-0345 correction 2026-12-23): a key
per host, or after the isolate guest has node-crypto. A program that reads the key also expects TLS,
which rifty has not. Others rifty has in part: `ncrypto` goes with `openssl`; `ada` 3.4.4 is in the isolate
guest only (ADR-0590); of `undici` 7.25.0 the fetch classes (ADR-0541); `acorn` 8.16.0 is an internal
dependency; `sqlite` is 3.49.1 here, Node's 3.53.0 (ADR-0615). For a library rifty does not run (`uv`,
`nghttp2` …) a key claims what is not there, and its absence is a TypeError in code that never uses it.
Parity-first either way.
