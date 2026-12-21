# node-forge tree — original npm fixture

2026-12-20, Node v24.16.0 / npm 11.21.3. `v1/` holds a root manifest (`node-forge` 1.4.5, no
dependencies) and its npm-authored v3 lock, generated in an empty temporary directory:

`npm install --package-lock-only --ignore-scripts --no-audit --no-fund --registry https://registry.npmjs.org --cache <temporary-cache>`

`packages/node-forge-1.4.5.tgz`: the original response from the lock's `resolved` URL; never
repacked or patched. `provenance.json` records URL, version, SHA512 SRI and byte size;
`src/npm-tree-files.ts` verifies them against the lock before system `tar` extracts it. 465,279
bytes, 59 files; one not UTF-8, `flash/swf/SocketPool.swf` (Flash socket pool, never loaded by
Node code), listed `binary` and left out. Consumer: `cases/crypto/node-forge-fallback`.
