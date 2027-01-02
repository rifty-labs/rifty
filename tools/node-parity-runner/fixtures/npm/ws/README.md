# ws trees — original npm fixture

2026-12-31, Node v24.16.0 / npm 11.21.3. `v7`: `ws` 7.5.16, `v8`: `ws` 8.23.4 — the
latest of each major; no dependencies (`bufferutil`, `utf-8-validate` are optional peers).
Manifest + npm-authored v3 lock generated in an empty temporary directory:

`npm install --package-lock-only --ignore-scripts --no-audit --no-fund --registry https://registry.npmjs.org --cache <temporary-cache>`

`packages/*.tgz`: original responses from each lock `resolved` URL; never
repacked or patched. `provenance.json` records URL, version, SHA512 SRI and
byte size; `src/npm-tree-files.ts` verifies them against the lock.
2 tarballs, 67,242 bytes, 34 files, all UTF-8 text.
