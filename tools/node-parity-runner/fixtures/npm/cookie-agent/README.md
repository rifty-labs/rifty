# cookie agent trees — original npm fixture

2026-12-31, Node v24.16.0 / npm 11.21.3. `v9`: `http-cookie-agent` 9.0.0 (`agent-base` 9), `v6`:
6.0.8 (`agent-base` 7), each with `tough-cookie` 4.1.4, which both allow (`tough-cookie` 6 and its
`tldts`, 1 MB, measured the same, PR text). Manifest + npm-authored v3 lock per tree, generated in its
directory:

`npm install --package-lock-only --ignore-scripts --no-audit --no-fund --registry https://registry.npmjs.org --cache <temporary-cache>`

`packages/*.tgz`: original responses from each lock `resolved` URL; never repacked or patched.
`provenance.json` records URL, version, SHA512 SRI and byte size; `src/npm-tree-files.ts` verifies
them against the lock. 11 tarballs, 285,699 bytes, all UTF-8 text.
