# Rollup companion frontier — original npm fixtures

2026-09-08, Node24.16.0/npm11.17.0. Each input directory contains the original
manifest and npm-authored v3 lock. Generated in an empty temporary directory:

`npm install --package-lock-only --ignore-scripts --no-audit --no-fund --registry https://registry.npmjs.org --cache <temporary-cache>`

- `root`: ordinary Rollup4.63.1; npm never adds rifty's WASM companion.
- `retained`: caller also pins @rollup/wasm-node4.63.1. Both packages claim
  ordinary `rollup` bins; existing rifty policy refuses this co-demand.
- `conflict`: caller pins @rollup/wasm-node4.62.2; same bin-co-demand exclusion.
  Its original older companion identity supplies a retained-pin fault input.
- `nested`: Vite7.3.6 + root Rollup4.42.0 + esbuild0.28.0. Vite's ^4.43 request
  pins nested Rollup4.63.1. Both trigger versions are in existing ^4 support.

`packages/*.json`: original exact-version registry responses from
`https://registry.npmjs.org/<encoded-name>/<version>`. `*.tgz`: original response
from each `dist.tarball`; never repacked or patched. `provenance.json` records
URLs, exact versions, SHA512 SRI and byte sizes; fixture loader verifies them.
Metadata JSON is formatted; original metadata fields and tarball bytes remain.
20tarballs, 9,727,725bytes. Native optional tarballs are omitted: actual npm locks
retain their pins; retained traversal skips them before HTTP. Fresh-install
controls model their missing fixture metadata as unavailable optional HTTP.

Extra tarballs are declared Rollup companions and esbuild-wasm0.28.0. All
ordinary dependency archives come from these real locks. Fault tests explicitly
mutate copies of input locks or HTTP responses; committed inputs stay unchanged.
Positive retained-companion controls use the real lock returned by a fresh
existing rifty install of `root`, then replay it in a fresh Memory VFS. This
retains companion provenance without inventing ordinary root dependencies or
removing upstream bins. The producer canonicalizes root dependency order before
installing; the nested case preserves every ordinary caller pin and adds only
both scoped companions plus attested esbuild-wasm. A separate omitted ordinary
child case remains a refusal. No new placement or general nested compatibility.

Independent real Node oracle: the same Vite7.3.6/Rollup4.63.1/esbuild0.28.0 pins
passed `npm ci --ignore-scripts` then real `vite build` (3modules, exit0).
Producer contract also executes the extracted adapted Rollup through real Node;
WASM parser must produce an executable bundle returning42.

2026-09-13: original Rollup/@rollup/wasm-node4.63.2 responses added for the
current Vite snapshot regenerated after ADR-0433. Exact URL/version/SHA512 were
checked against that producer's lock; existing manifests/locks remain unchanged.

2026-10-13: five original exact-version responses added for PR341's rebaked
Vite/TypeScript snapshots: Rollup/@rollup/wasm-node4.64.5, PostCSS8.5.30,
nanoid3.3.20 and source-map-js1.2.2. URLs/SHA512/bytes checked against the
committed Vite lock; prior fixtures remain byte-identical. The permanent
browser-registry closure test rejects a bake whose required originals are absent.

2026-12-26, Node24.16.0/npm11.21.3, same command: `twin-optional` (Rollup4.71.1:
from 4.67.5 only `@rollup/wasm-node` asks for `@napi-rs/lzma-linux-x64-gnu`, so the npm lock has
no pin for it) and `repick` (`esbuild@^0.28.0`, npm pins 0.28.2; no-COI rifty picks 0.28.0).
Original exact-version responses added: Rollup/@rollup/wasm-node4.71.1, @types/estree1.0.11
(with tarballs). No esbuild0.28.2 answer: rifty drops npm's pin of it before Arborist runs.
`provenance.json` `metadata`: original responses with no tarball, for packages rifty never downloads — lzma1.5.3, fsevents2.3.3, the 26 `@esbuild/*`0.28.0. The loader
answers their packuments as the registry does; their tarballs stay unexpected HTTP. Before this,
an unexpected packument threw, an optional failure that hid their lock entries.
