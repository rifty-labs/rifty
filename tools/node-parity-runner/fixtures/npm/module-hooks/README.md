# require-in-the-middle + mockery tree — original npm fixture

2026-12-30, Node v24.16.0 / npm 11.21.3. `v1/` holds a root manifest (`require-in-the-middle` 8.0.1,
`mockery` 2.1.0) and its npm-authored v3 lock, generated in an empty temporary directory:

`npm install --package-lock-only --ignore-scripts --no-audit --no-fund --registry https://registry.npmjs.org --cache <temporary-cache> --prefer-online`

`packages/*.tgz`: the original responses from the lock's `resolved` URLs; never repacked or patched.
`provenance.json` records URL, version, SHA512 SRI and byte size; `src/npm-tree-files.ts` verifies
them against the lock before system `tar` extracts them. Consumer: `cases/modules/module-hooks-npm-{eval,mockery}`.
