// `docs/public/compat/README.md` index (split from `cli.js`, file-size ratchet).
export function renderReadme(legend) {
  return `# Compatibility matrices

These files are the public claim surface for rifty compatibility. Treat missing areas as
undocumented, not supported. The point is honest fit: tested support, visible caveats, and loud
unsupported rows.

Each markdown here cites the covering tests in \`tests/conformance/\` and \`tests/integration/\` for a
Node-compatible area. \`fs.md\`/\`streams.md\`/\`http.md\`/\`zlib.md\`/\`git.md\`/\`esbuild-js-api.md\`/\`lightningcss.md\`/\`sass-embedded.md\`/\`vite-command.md\` are rendered by \`pnpm compat:generate\`
from static inventories whose cited test files are existence-checked, not re-run — deriving statuses
from test RESULTS is tracked in \`docs/backlog/toolchain-build/compat-matrix-test-result-sink\`.

- [modules.md](./modules.md) — M2 (Modules)
- [buffer.md](./buffer.md) — \`Buffer\` polyfill (\`@riftydev/io\`)
- [fs.md](./fs.md) — \`node:fs\` runtime VFS subset
- [streams.md](./streams.md) — \`node:stream\` subset
- [http.md](./http.md) — \`node:http\` / browser-local port registry subset
- [crypto.md](./crypto.md) — \`node:crypto\`: hashes, HMAC, random; keys, signatures, password hashing, ciphers, key generation, ECDH/DH, RSA encryption (Node's own, ADR-0630); X.509 certificates; primes, argon2 absent
- [zlib.md](./zlib.md) — \`node:zlib\` deflate family and CRC-32 (ADR-0573)
- [ts-language-service.md](./ts-language-service.md) — in-browser \`ts.LanguageService\` over the VFS (\`@riftydev/ts-language-service\`, ADR-0166)
- [package-tooling.md](./package-tooling.md) — real package CLIs in the browser shell (Prettier, ESLint, typed \`typescript-eslint\`)
- [esbuild-js-api.md](./esbuild-js-api.md) — the requested version of upstream esbuild-wasm with and without COI; what is left out without COI (ADR-0539, ADR-0543)
- [lightningcss.md](./lightningcss.md) — the version asked for over upstream lightningcss-wasm, with and without COI (parity vs native Node 24; \`projectRoot\` hash ceiling); node-entry/version/acquisition refusals, missing CLI/types (ADR-0543/0361/0371)
- [sass-embedded.md](./sass-embedded.md) — sass-embedded of the version asked for as a facade over the pure-JS sass of that version; direct construction, initialized-compiler reflection, CLI/watch/types gaps, and the sync-importer divergence stay visible (ADR-0344)
- [git.md](./git.md) — git over the VFS (isomorphic-git, ADR-0167); offline-faithful porcelain + smart-HTTP network ceiling
- [vite-command.md](./vite-command.md) — playground \`vite\` command through the installed \`.bin\` CLI (ADR-0174)
- [vitest.md](./vitest.md) — \`vitest run\` for exactly vitest 4.1.11 on Vite 8.4.1 in the browser shell (COI), both pools; unclaimed modes and versions stay loud or ⚠️
- [shell.md](./shell.md) — \`@riftydev/shell\` command language: bash's lines with redirects, heredocs, \`$(…)\`, \`\${X:-y}\`, \`$((…))\`, \`if\`, \`case\`, loops, \`[\`, \`export\`, \`set -e\`, functions, \`eval\` and \`source\`; \`[[\` and arrays stay loud
- [process.md](./process.md) — process lifecycle / event-loop drain + the drain-cap divergence (ADR-0152); the terminal \`node <file>\` command + its gaps (ADR-0155/0157)
- [test.md](./test.md) — \`node:test\` and \`node --test\`: Node's own runner (ADR-0700); coverage, snapshots, watch and module mocks refused
- [isolate-host.md](./isolate-host.md) — \`@riftydev/isolate-host\` \`runCode\` in a V8 isolate (ADR-0557): parity corpus, limits, declared ceilings; custom embedders of \`@riftydev/isolate-guest\` (ADR-0558)
- [wasi.md](./wasi.md) — WASI preview1 syscall surface (\`@riftydev/runtime-wasi\`)
- [incompatible-packages.md](./incompatible-packages.md) — packages rifty can't run (native deps)
- (sqlite.md — coming with the \`node:sqlite\` \`DatabaseSync\` shim, ADR-0065)
- [no-coi.md](./no-coi.md) — a page without cross-origin isolation: the tools that run, the ones that do not and why
- [Browser versions, modes, persistence and executed evidence](browsers.md)

${legend}
`;
}
