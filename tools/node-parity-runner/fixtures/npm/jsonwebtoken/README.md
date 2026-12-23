# jsonwebtoken tree — original npm fixture

2026-12-23, Node v24.16.0 / npm 11.21.3. `v1/` holds a root manifest (`jsonwebtoken` 9.0.3) and its
npm-authored v3 lock, generated in an empty temporary directory:

`npm install --package-lock-only --ignore-scripts --no-audit --no-fund --registry https://registry.npmjs.org --cache <temporary-cache>`

`packages/*.tgz`: the original responses from the lock's `resolved` URLs; never repacked or patched.
`provenance.json` records URL, version, SHA512 SRI and byte size; `src/npm-tree-files.ts` verifies
them against the lock before system `tar` extracts them. Consumer: `cases/crypto/jsonwebtoken`.
