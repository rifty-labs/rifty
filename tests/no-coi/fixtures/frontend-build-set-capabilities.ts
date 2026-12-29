/**
 * The frontend-build set's capabilities by source path, one table for the set spec's request rows
 * (what its owner fetched) and the artifact row (`tests/integration/no-coi-set-artifacts.test.ts`:
 * what a host's bundler emits).
 *
 * Source files that make each capability, as repo paths. Start: the cut plan's attribution
 * (`caps.mjs`), owner realm only (no SW files). Not net: `io/src/preview-protocol.ts`, re-exported
 * by io's index. Not shell: exec lookup, which stays with child processes (cut plan §3 PR 5): the
 * executor over it (`exec-commands.ts` and its entry, `exec-commands-part.ts`; sh is a part handed in), `#!`/PATH (`executable-file.ts`,
 * `program-dirs.ts`) and the names it reads (`command-names.ts`). Exec lookup imports nothing of the
 * shell; what it starts as sh, sh preflights (`sh-file.ts`, shell). npm installer as
 * #934's packed guard draws it: every npm-client source but what reads an installed tree, a new
 * file the installer's until listed.
 * QuickJS's prebundled deps need no pattern: only `builtins/vm/` imports them.
 * zlib: the engine and its WASM, the group and `node:zlib`'s module; io's lib/zlib.js
 * (`node-zlib.js`), `createNodeZlib` and the constants table (ADR-0616: only what composes zlib imports them).
 * fetch: Node's (undici's classes, its network, the installer that composes it in a generic realm).
 * Not what every realm keeps around it (`fetch-globals.ts`: the host's fetch, web streams, the
 * streaming-Wasm ceiling), nor io's `host-fetch.ts` (rifty's own resource I/O).
 * readline: Node's lib/readline (generated), its bindings and string width, the group.
 * web streams: Node's (generated), their binding over the root core, `node:stream/web`'s module,
 * their transfer between realms, the group. Not what rifty's own I/O reads (the host's classes).
 * twin preparation: the owner's (each launch, the kernel's `twin.prepare`), the child's half (its
 * hook and the rules module it loads at each launch), the catalogue hook. Not the trigger test its
 * absence keeps (`no-coi-twin-detection.ts`, shadow-registry's `twin-triggers.ts`), nor twin delivery
 * (npm-client, the installer's).
 */
export const CAPABILITIES = {
  net: [
    /^packages\/net\/src\/(?!sqlite\/)/,
    /^packages\/workbench\/src\/workers\/(?:resident-node-entry|no-coi-net)\.ts$/,
  ],
  shell: [
    /^packages\/shell\/src\/(?!commands\/_?git|(?:exec-commands(?:-part)?|executable-file|program-dirs|command-names)\.ts$)/,
    /^packages\/workbench\/src\/workers\/no-coi-project-(?:command|shell)\.ts$/,
    /^packages\/workbench\/src\/glue\/run-nested-shell-command\.ts$/,
  ],
  'OPFS storage': [/^packages\/vfs\/src\/opfs/],
  vm: [
    /^packages\/runtime-js\/src\/builtins\/vm\/(?!callsite-projection\.ts$|engine-name\.ts$)/,
    /^packages\/runtime-js\/src\/builtins\/groups\/vm\.ts$/,
  ],
  WASI: [
    /^packages\/runtime-wasi\/src\//,
    /^packages\/runtime-js\/src\/builtins\/(?:wasi|groups\/wasi)\.ts$/,
  ],
  'npm installer': [
    /^packages\/npm-client\/src\/(?!(?:installed|package-bin|lockfile-lookup|dep-snapshot-envelope|tarball-integrity|semver|npm-alias|overrides|internal\/shadow\/(?:planner|registry-projection|schema-one-identity|admission|runtime-tier))\.ts$)/,
    /^packages\/workbench\/src\/(?:glue\/(?:registry-fetch|npm-shell-command)|workers\/no-coi-(?:toolchain-install|install-claims))\.ts$/,
  ],
  zlib: [
    /^packages\/runtime-js\/src\/zlib-engine\//,
    /^packages\/runtime-js\/src\/builtins\/(?:groups\/)?zlib\.ts$/,
    /^packages\/io\/src\/streams\/(?:zlib\.ts|node\/zlib-constants\.ts|node\/generated\/node-zlib\.js)$/,
  ],
  fetch: [/^packages\/runtime-js\/src\/builtins\/(?:fetch\/|fetch-keepalive\.ts$)/],
  readline: [
    /^packages\/runtime-js\/src\/builtins\/(?:readline(?:\.ts$|\/)|groups\/readline\.ts$)/,
  ],
  'web streams': [
    /^packages\/io\/src\/streams\/(?:web-streams\.ts|node\/web\.ts|node\/generated\/node-webstreams\.js)$/,
    /^packages\/runtime-js\/src\/(?:internal\/web-stream-transfer\.ts|builtins\/(?:stream-web|groups\/web-streams)\.ts)$/,
  ],
  'twin preparation': [
    /^packages\/workbench\/src\/workers\/no-coi-(?:twin-preparation|twin-rules)\.ts$/,
    /^packages\/runtime-js\/src\/module-loader\/twin-substitution\.ts$/,
  ],
} satisfies Record<string, readonly RegExp[]>;
export type Capability = keyof typeof CAPABILITIES;
