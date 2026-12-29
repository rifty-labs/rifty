# The bench project's registry

Original npm archives for `tools/perf/no-coi-build/project/package-lock.json` (the goal's
scenario, epic no-coi-composable-sandbox): every non-optional lock entry, as `resolved` served it,
SRI checked against the lock. `provenance.json`: `name@version` → archive (relative path), SHA-512
SRI, length, registry URL. 121 archives here (14,397,183 bytes, 2026-12-28); 17 linked by integrity
from the other fixtures under `tests/integration/fixtures/registry`, `@rollup/wasm-node@4.71.1` among them: rifty's rollup
companion, not in the lock, nor is its `esbuild-wasm@0.28.2`.

Not vendored: the lock's 53 optional entries (esbuild's and rollup's natives, `fsevents`). rifty's
producer never asks for them; the metadata-only answers come from `rollup-companions`
 (`frontend-build-snapshot.ts` `vendoredRegistry`). Node's recorder fetches its
own platform's natives from the upstream, the lock's SRI checked
(`tests/no-coi/fixtures/frontend-build-bench-node-dist.mts`).

Changing the lock → re-vendor its new entries and re-record Node's `dist`.
