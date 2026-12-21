# @clack/prompts tree — original npm fixture

2026-12-18, Node v24.16.0 / npm 11.21.3. `v1`: `@clack/prompts` 1.9.0 — what
create-vite 9.4.1 (`^1.9.0`) resolves — with `@clack/core` 1.6.0,
`fast-string-truncated-width` 3.0.3, `fast-string-width` 3.0.2, `fast-wrap-ansi` 0.2.4,
`sisteransi` 2.0.1. Manifest + npm-authored v3 lock generated in an empty temporary directory:

`npm install --package-lock-only --ignore-scripts --no-audit --no-fund --registry https://registry.npmjs.org --cache <temporary-cache>`

`packages/*.tgz`: original responses from each lock `resolved` URL; never
repacked or patched. `provenance.json` records URL, version, SHA512 SRI and
byte size; `src/npm-tree-files.ts` verifies them against the lock.
