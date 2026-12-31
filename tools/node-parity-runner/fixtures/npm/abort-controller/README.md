# abort-controller tree — original npm fixture

2026-12-31, Node v24.16.0 / npm 11.21.3. `v3`: `abort-controller` 3.0.0 (an `AbortController`
polyfill: no `reason`, no `throwIfAborted`) plus `event-target-shim` 5.0.1. Manifest + npm-authored
v3 lock generated in an empty temporary directory:

`npm install --package-lock-only --ignore-scripts --no-audit --no-fund --registry https://registry.npmjs.org --cache <temporary-cache>`

`packages/*.tgz`: original responses from each lock `resolved` URL; never repacked or patched.
`provenance.json` records URL, version, SHA512 SRI and byte size; `src/npm-tree-files.ts` verifies
them against the lock. 2 tarballs, 54,764 bytes, 24 files, all UTF-8 text.
