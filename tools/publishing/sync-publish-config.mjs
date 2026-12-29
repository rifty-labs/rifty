#!/usr/bin/env node
/**
 * Sync the npm-publish configuration across every publishable @riftydev package
 * (ADR-0070). Single source of truth: edit the SPEC below (or add a package),
 * then run `pnpm sync:publish`. Idempotent — safe to re-run.
 *
 * What it writes per package:
 *   - package.json: drops `private`, sets version/license/repo/keywords,
 *     `sideEffects`, `files`, a `build` script, and a `publishConfig` block that
 *     overrides main/module/types/exports to point at the built `dist/` (pnpm
 *     applies publishConfig only to the PUBLISHED manifest, so the in-repo
 *     `exports` keep pointing at raw `./src/*.ts` for the fast dev/HMR loop).
 *   - tsup.config.ts: one ESM + bundled-.d.ts entry per public export; with `partsGraph`, the
 *     entries under that prefix in tsup.parts.config.ts instead, a graph of their own.
 *
 * The dev `exports`/`main`/`module`/`types` are intentionally left on `./src`.
 */
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LINK } from './third-party-notices.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
const checkOnly = args.length === 1 && args[0] === '--check';
if (args.length > 0 && !checkOnly) {
  throw new Error(`Unknown sync-publish-config arguments: ${args.join(', ')}`);
}

// ─── Release knobs ──────────────────────────────────────────────────────────
const VERSION = '0.1.0';
// VERIFY this matches the real GitHub repo (owner/name). Used for the npm
// "Repository"/"Homepage" links and for npm provenance on release.
const REPO_URL = 'https://github.com/rifty-labs/rifty';
const AUTHOR = 'vanilla-wave <vizetmail@gmail.com>';
const BASE_KEYWORDS = ['rifty', 'browser', 'webcontainer'];

// ─── Per-package publish spec ────────────────────────────────────────────────
// sideEffects: false (pure, tree-shakeable) OR an array of files that run import-time
// registration/bootstrap and must never be tree-shaken away: each `dist` entry and its `src`
// (a workspace host bundles sources; `tests/integration/effect-entries.test.ts`).
// addExports: subpath exports to add to the dev exports map before deriving.
// dropExports: dev-only subpaths to exclude from the published exports.
// partsGraph: a dist prefix whose entries tsup builds as a second graph (`tsup.parts.config.ts`, into
// `dist/<prefix>`, after the first; `build` runs both): with them in one graph esbuild splits the other
// entries' chunks otherwise (ADR-0622 2026-12-28).
const SPEC = {
  '@riftydev/react': {
    dir: 'packages/react',
    build:
      'tsup && node ../../tools/publishing/build-react-terminal.mjs && node ../../tools/publishing/build-react-editor.mjs',
    external: ['#xterm-styles', '#monaco'],
    sideEffects: false,
    keywords: ['react', 'workbench', 'live-preview'],
  },
  '@riftydev/agent': {
    dir: 'packages/agent',
    sideEffects: false,
    // MIT notice for the ported pi CLI code (ADR-0569).
    extraFiles: ['THIRD_PARTY_NOTICES.md'],
    // Patch/glob/grep for hosts with their own loop; no Pi, no session (ADR-0424 correction 2026-12-03).
    addExports: { './project-tools': './src/project-tools/index.ts' },
    keywords: ['ai', 'coding-agent', 'tools', 'sandbox'],
  },
  // Umbrella front door (EPIC B / ADR-0071). `@riftydev/sdk`: re-exports every
  // @riftydev/* layer on a subpath plus the framework-free createSandbox()
  // façade. First-party deps stay external (DD-1), so subpath imports share the
  // same singleton state as direct @riftydev/* imports. (Was unscoped `rifty`
  // per DD-2, but npm blocked that name as too similar to existing packages.)
  '@riftydev/sdk': {
    dir: 'packages/rifty',
    sideEffects: false,
    keywords: ['runtime', 'sdk', 'sandbox', 'node-compatible', 'wasi'],
  },
  '@riftydev/io': {
    dir: 'packages/io',
    noticesLink: true, // bundles third-party code (Node's lib/events.js): dist/THIRD_PARTY_NOTICES.md
    sideEffects: false,
    // Node's stream core, for the guest bundle's build (ADR-0575 §7).
    dropExports: ['./streams/node'],
    // Node's lib/zlib.js on a core, for the zlib group only: no entry the core's importers load
    // holds it, so it never shares their files (ADR-0616).
    addExports: {
      './internal/zlib': './src/streams/zlib.ts',
      // The root less its stream stack: the no-COI owner's start graph, apart from the stream core,
      // which comes with what runs a program (ADR-0620).
      './internal/primitives': './src/primitives.ts',
      // Node's web streams over the root core, for the 'web-streams' group only (ADR-0621): no entry a
      // program's other code loads holds them.
      './internal/web-streams': './src/streams/web-streams.ts',
      // The realm's web classes: of a page only its lazy preview half reads them, `internal` its start too.
      './internal/web-classes': './src/util/realm-web-classes.ts',
      // Rifty's own timers, for the same half: a page's start reads `internal` and needs none.
      './internal/timers': './src/util/realm-timers.ts',
    },
    // Private split point. Preview-only consumers can discard the stream core.
    privateEntries: { 'stream-host': 'src/streams/host.ts' },
    keywords: ['stream', 'buffer', 'eventemitter'],
  },
  '@riftydev/vfs': {
    dir: 'packages/vfs',
    sideEffects: false,
    addExports: {
      // The SDK page's eager graph: it must not name an entry that links the backends.
      './internal/pure': './src/pure.ts',
      // OPFS storage, handed to `initializeBackend` by the realm's starter: `./internal` holds none of it.
      './internal/opfs': './src/opfs-storage.ts',
    },
    keywords: ['vfs', 'opfs', 'filesystem'],
  },
  '@riftydev/kernel': {
    dir: 'packages/kernel',
    addExports: {
      './internal': './src/internal/index.ts',
      // Handler table + codecs: the no-COI owner's start graph, apart from ProcessManager and
      // Worker stdio, which come with what runs a program (ADR-0620).
      './internal/rpc': './src/rpc-handlers.ts',
    },
    sideEffects: ['./src/worker-entry.ts', './dist/worker-entry.js'],
    keywords: ['kernel', 'worker', 'ipc', 'sharedarraybuffer'],
  },
  '@riftydev/net': {
    dir: 'packages/net',
    noticesLink: true, // bundles third-party code (Node's lib/_http_*.js): dist/THIRD_PARTY_NOTICES.md
    minifyPageScript: true, // the WebSocket bridge's text
    dropExports: ['./sql.wasm'], // static asset, excluded from tsup entries
    assetExports: { './sql.wasm': './vendor/sql-wasm.wasm' },
    extraFiles: ['vendor'],
    sideEffects: [
      './src/register-builtins.ts',
      './src/sqlite/register-builtins.ts',
      './dist/register-builtins.js',
      './dist/sqlite/register-builtins.js',
    ],
    addExports: {
      // The same modules as groups, for a worker entry's list (`@riftydev/runtime-js/internal/builtins/*`).
      './internal/builtins': './src/builtins.ts',
      './internal/sqlite-builtins': './src/sqlite/builtins.ts',
    },
    keywords: ['http', 'net', 'websocket', 'sqlite'],
  },
  '@riftydev/git': { dir: 'packages/git', sideEffects: false, keywords: ['git', 'vcs'] },
  '@riftydev/runtime-js': {
    dir: 'packages/runtime-js',
    noticesLink: true, // bundles third-party code: dist/THIRD_PARTY_NOTICES.md
    sideEffects: [
      './src/worker-entry.ts',
      './src/ipc/install-process.ts',
      './dist/index.js',
      './dist/worker.js',
      './dist/install-process.js',
    ],
    removeDeps: ['acorn-walk'], // declared but never imported (ADR-0070 D6)
    // Source-only entry for the isolate bundle. Browser zlib imports the same engine directly.
    dropExports: [
      './zlib-engine',
      './amaro.wasm',
      './node-crypto.wasm',
      './http-parser.wasm',
      './zlib.wasm',
      './brotli.wasm',
      './node-assert.js',
      './node-comparisons.js',
      './node-domain.js',
      './node-members.js',
      './node-sockets.js',
      './node-websocket.js',
      './node-glob.js',
      './node-test.js',
      './vm-engine.js',
      './module-hooks.js',
      './parcel-watcher.js',
      './fs-cp.js',
      './watch-mode.js',
      './node-options.js',
      './node-source-map.js',
    ],
    // Beside the module that asks for it, in src and in dist (ADR-0640).
    assetExports: {
      './amaro.wasm': {
        dev: './src/typescript/generated/amaro.wasm',
        published: './dist/amaro.wasm',
      },
      './vm-engine.js': {
        dev: './src/builtins/vm/generated/vm-engine.js',
        published: './dist/vm-engine.js',
      },
      './module-hooks.js': {
        dev: './src/module-loader/generated/module-hooks.js',
        published: './dist/module-hooks.js',
      },
      './parcel-watcher.js': {
        dev: './src/builtins/parcel-watcher/generated/parcel-watcher.js',
        published: './dist/parcel-watcher.js',
      },
      './fs-cp.js': {
        dev: './src/builtins/fs-cp/generated/fs-cp.js',
        published: './dist/fs-cp.js',
      },
      './watch-mode.js': {
        dev: './src/builtins/watch-mode/generated/watch-mode.js',
        published: './dist/watch-mode.js',
      },
      './node-options.js': {
        dev: './src/internal/node-options/generated/node-options.js',
        published: './dist/node-options.js',
      },
      './node-crypto.wasm': {
        dev: './src/node-crypto/generated/node-crypto.wasm',
        published: './dist/node-crypto.wasm',
      },
      './http-parser.wasm': {
        dev: './src/node-http-parser/generated/http-parser.wasm',
        published: './dist/http-parser.wasm',
      },
      './node-source-map.js': {
        dev: './src/source-maps/generated/node-source-map.js',
        published: './dist/node-source-map.js',
      },
      './zlib.wasm': {
        dev: './src/zlib-engine/generated/zlib.wasm',
        published: './dist/zlib.wasm',
      },
      './brotli.wasm': {
        dev: './src/zlib-engine/generated/brotli.wasm',
        published: './dist/brotli.wasm',
      },
      './node-assert.js': {
        dev: './src/builtins/node-assert/generated/node-assert.js',
        published: './dist/node-assert.js',
      },
      './node-comparisons.js': {
        dev: './src/builtins/deep-equal/generated/node-comparisons.js',
        published: './dist/node-comparisons.js',
      },
      './node-domain.js': {
        dev: './src/builtins/node-domain/generated/node-domain.js',
        published: './dist/node-domain.js',
      },
      './node-members.js': {
        dev: './src/builtins/node-members/generated/node-members.js',
        published: './dist/node-members.js',
      },
      './node-sockets.js': {
        dev: './src/builtins/node-sockets/generated/node-sockets.js',
        published: './dist/node-sockets.js',
      },
      './node-websocket.js': {
        dev: './src/builtins/fetch/generated/node-websocket.js',
        published: './dist/node-websocket.js',
      },
      './node-glob.js': {
        dev: './src/builtins/node-glob/generated/node-glob.js',
        published: './dist/node-glob.js',
      },
      './node-test.js': {
        dev: './src/builtins/node-test/generated/node-test.js',
        published: './dist/node-test.js',
      },
    },
    build: 'tsup && node ../../tools/publishing/copy-runtime-files.mjs',
    // execSync handler seam (ipc/exec-sync-handler): a host realm that owns the
    // dispatcher (calls spawnWorker) registers the 'execSync' handler here so
    // kernel-spawned guests run execSync end-to-end (e.g. the COI-Worker e2e
    // harness). The playground page never require()s child_process, so the lazy
    // first-require install never fires on the dispatcher-owning realm.
    addExports: {
      // Repo-only composition seam shared by SDK + Workbench. The packed
      // consumer suite proves its JS and declaration graph; root stays closed.
      './internal': './src/internal/index.ts',
      // Repo-only too: the builtin groups a worker entry lists, and the boot it then calls. One
      // subpath each, so what a list leaves out is out of the entry's graph, not up to tree shaking.
      './internal/builtins/base': './src/builtins/groups/base.ts',
      './internal/builtins/child-process': './src/builtins/groups/child-process.ts',
      './internal/builtins/readline': './src/builtins/groups/readline.ts',
      './internal/builtins/node-test': './src/builtins/groups/node-test.ts',
      './internal/builtins/web-streams': './src/builtins/groups/web-streams.ts',
      './internal/builtins/vm': './src/builtins/groups/vm.ts',
      './internal/builtins/wasi': './src/builtins/groups/wasi.ts',
      './internal/builtins/worker-threads': './src/builtins/groups/worker-threads.ts',
      './internal/builtins/zlib': './src/builtins/groups/zlib.ts',
      './internal/runtime-worker': './src/runtime-worker.ts',
      // The boot without what runs a program: an owner that loads that later (no-COI, ADR-0620).
      './internal/runtime-worker-boot': './src/runtime-worker-boot.ts',
      // Workbench loads the hook without importing the rest of the loader or changing isolate boot.
      './internal/twin-substitution': './src/module-loader/twin-substitution.ts',
      // What a kernel worker sets up before its program, apart from the module loader `./internal` has.
      './internal/worker-realm': './src/worker-realm.ts',
      // Over `node-entry.ts`: the published runNodeEntry has every builtin registered.
      './builtins/node-entry': './src/builtins/node-entry-public.ts',
      './ipc/exec-sync-handler': './src/ipc/exec-sync-handler.ts',
      // The real node:child_process surface (execSync/spawn/exec/fork). Exposed
      // so a kernel-spawned guest entry (kind:'url', no module loader) can call
      // the genuine execSync client without re-implementing the SAB gate.
      './builtins/child_process': './src/builtins/child_process.ts',
      './builtins/process-identity': './src/builtins/process-identity.ts',
      // node:os / node:path faithful shims (ADR-0026) exposed so a browser bundle
      // containing a heavy node-targeting dep (the `typescript` engine in the
      // ts-language-service worker, ADR-0166) can ALIAS the bare `os`/`path`
      // specifiers to the REAL rifty shims instead of an empty browser stub
      // (`os.platform is not a function` at the dep's module-eval). Not a new
      // mechanism — the same modules already back the `require('os')` registry.
      './builtins/os': './src/builtins/os.ts',
      './builtins/path': './src/builtins/path.ts',
      './builtins/perf_hooks': './src/builtins/perf_hooks.ts',
      './builtins/fs': './src/builtins/fs.ts',
    },
    keywords: ['runtime', 'node-compatible', 'module-loader'],
  },
  '@riftydev/runtime-wasi': {
    dir: 'packages/runtime-wasi',
    sideEffects: ['./src/worker-entry.ts', './dist/worker-entry.js'],
    addExports: { './wasi': './src/wasi.ts', './worker-entry': './src/worker-entry.ts' },
    keywords: ['wasi', 'wasm'],
  },
  '@riftydev/npm-client': {
    dir: 'packages/npm-client',
    noticesLink: true, // bundles third-party code (npm's Arborist): dist/THIRD_PARTY_NOTICES.md
    sideEffects: false,
    // `./installed`: snapshot apply and a saved open without the installer.
    addExports: { './internal': './src/internal/index.ts', './installed': './src/installed.ts' },
    keywords: ['npm', 'semver', 'install'],
  },
  '@riftydev/shell': {
    dir: 'packages/shell',
    sideEffects: false,
    // A no-COI composition's exec without sh (the shell's absence): its own entry, so a host taking
    // only it gets no shell (ADR-0622 2026-12-28).
    addExports: { './internal/exec-commands': './src/exec-commands-part.ts' },
    // In the graph of the root and `./child-commands` it split their chunks otherwise.
    partsGraph: 'internal',
    build: 'tsup && tsup --config tsup.parts.config.ts',
    keywords: ['shell', 'bash'],
  },
  // ADR-0558: the isolate guest for custom embedders; `./guest.js` is the bundle (an asset, no .d.ts).
  '@riftydev/isolate-guest': {
    dir: 'packages/isolate-guest',
    build: 'tsup && node scripts/build-guest.mjs',
    // The guest bundle's build (esbuild, from src): Node's URL installed at load (ADR-0590), an
    // import for its effect only, dropped under `false`. The published `guest.js` is built already.
    sideEffects: ['./src/guest/node-url/install.ts'],
    assetExports: { './guest.js': './dist/guest.js' },
    keywords: ['isolate', 'isolated-vm', 'sandbox', 'node-compatible'],
  },
  // ADR-0557: Node-only host. `build` adds the child entry + guest IIFE runCode loads from dist/.
  '@riftydev/isolate-host': {
    dir: 'packages/isolate-host',
    // The guest bundle it copies is the export's: build that first (a `--filter` build skips deps).
    build: 'pnpm --dir ../isolate-guest run build && tsup && node scripts/build-runtime.mjs',
    sideEffects: false,
    keywords: ['isolate', 'isolated-vm', 'sandbox', 'node-compatible'],
  },
  '@riftydev/ts-language-service': {
    dir: 'packages/ts-language-service',
    noticesLink: true, // bundles third-party code: dist/THIRD_PARTY_NOTICES.md
    // The kernel `serve`-worker boot self-installs on load (auto-boot guard) —
    // mark it side-effecting so tree-shaking can't drop it (mirrors kernel/
    // runtime-wasi worker-entry).
    sideEffects: ['./src/worker/entry.ts', './dist/worker/entry.js'],
    // `./protocol` + `./lsp-types` are LIGHT subpaths (pure types/constants, NO
    // `typescript` engine) the playground page + owner relay import — so they get
    // the `rifty:ts-lsp` frame guards + LSP shapes WITHOUT pulling the whole TS
    // language service (the index re-exports service.ts → typescript) into the
    // page/owner bundle (ADR-0166 P1.9).
    addExports: {
      './protocol': './src/worker/protocol.ts',
      './lsp-types': './src/lsp-types.ts',
      './worker/entry': './src/worker/entry.ts',
    },
    // ADR-0177 retains the vendored TS std-lib bundle as a package/test resource;
    // it is an asset, not a JS entry, so no tsup bundling / .d.ts.
    assetExports: { './vendor/lib-bundle.json': './vendor/lib-bundle.json' },
    extraFiles: ['vendor'],
    keywords: ['typescript', 'language-service', 'lsp', 'diagnostics'],
  },
  '@riftydev/terminal': {
    dir: 'packages/terminal',
    sideEffects: false,
    addExports: {
      './autocomplete': './src/autocomplete.ts',
      './command-blocks': './src/command-blocks.ts',
      './export': './src/export.ts',
      './history': './src/history.ts',
      './state': './src/state.ts',
    },
    keywords: ['terminal', 'xterm'],
  },
  '@riftydev/service-worker': {
    dir: 'packages/service-worker',
    sideEffects: ['./src/sw.ts', './dist/sw.js'],
    // A Service Worker composition's parts, one entry each (`./sw` composes all three; ADR-0622 2026-12-28).
    addExports: {
      './internal/sw-lifecycle': './src/sw-lifecycle.ts',
      './internal/sw-sync-fs': './src/sync-fs-bridge.ts',
      './internal/sw-preview': './src/sw-preview.ts',
    },
    // In the graph of the root and `./sw` they split `sw.js` into chunks.
    partsGraph: 'internal',
    build: 'tsup && tsup --config tsup.parts.config.ts',
    keywords: ['service-worker', 'preview'],
  },
  '@riftydev/workbench': {
    dir: 'packages/workbench',
    build:
      'tsup && tsup --config tsup.parts.config.ts && node ../../tools/publishing/build-workbench-assets.mjs',
    sideEffects: [
      './src/workers/workbench-owner-bootstrap.ts',
      './src/workers/kernel-worker-entry.ts',
      './src/workers/node-entry-bootstrap.ts',
      './src/workers/dev-server-child-bootstrap.ts',
      './src/workers/ts-lsp-worker-entry.ts',
      './src/workers/no-coi-toolchain-worker.ts',
      './dist/owner-worker.js',
      './dist/kernel-worker.js',
      './dist/node-worker.js',
      './dist/dev-server-worker.js',
      './dist/typescript-worker.js',
      './dist/no-coi-toolchain-worker.js',
    ],
    addExports: {
      './no-coi-toolchain-worker': './src/workers/no-coi-toolchain-worker.ts',
      // A no-COI composition's parts, one entry each: nothing a composition can leave out shares
      // an entry with anything else (ADR-0622 2026-12-28). Stock's stage files compose them all.
      './internal/no-coi/worker': './src/workers/no-coi-worker.ts',
      './internal/no-coi/owner': './src/workers/no-coi-owner-part.ts',
      './internal/no-coi/program': './src/workers/no-coi-program-core.ts',
      './internal/no-coi/shell': './src/workers/no-coi-project-shell.ts',
      './internal/no-coi/project-command': './src/workers/no-coi-project-command.ts',
      './internal/no-coi/npm-install': './src/workers/no-coi-toolchain-install.ts',
      './internal/no-coi/npm-install-claims': './src/workers/no-coi-install-claims.ts',
      './internal/no-coi/native-twins': './src/workers/no-coi-twin-preparation.ts',
      './internal/no-coi/native-twins-absent': './src/workers/no-coi-twins-absent.ts',
      './internal/no-coi/shell-absent': './src/workers/no-coi-shell-absent.ts',
      './internal/no-coi/native-twins-part': './src/workers/no-coi-twins-part.ts',
      './internal/no-coi/native-twins-absent-part': './src/workers/no-coi-twins-absent-part.ts',
      './internal/no-coi/native-twins-absent-owner': './src/workers/no-coi-twins-absent-owner.ts',
    },
    // In stock's graph they moved its chunks' code and static-import order (ADR-0622 2026-12-28).
    partsGraph: 'internal/no-coi',
    keywords: ['workbench', 'development-environment', 'browser-runtime'],
  },
  '@riftydev/shadow-registry': {
    dir: 'tools/shadow-registry',
    noticesLink: true, // bundles third-party code: dist/THIRD_PARTY_NOTICES.md
    sideEffects: false,
    addExports: {
      './runtime': './src/runtime/index.ts',
      './runtime/common': './src/runtime/common.ts',
      './runtime/threaded-bindings': './src/runtime/threaded-bindings.ts',
      './runtime/twin-triggers': './src/runtime/twin-triggers.ts',
      './internal': './src/internal/index.ts',
    },
    keywords: ['npm-overrides'],
  },
};

const DESCRIPTIONS = {
  '@riftydev/agent':
    'Framework-free Pi coding agent over public rifty project hosts, with consumer-owned model transport and tools.',
  '@riftydev/sdk':
    'rifty SDK — a browser-based Node-compatible runtime + WASI runner. One install, all the parts, plus a framework-free createSandbox() façade.',
  '@riftydev/io':
    'Isomorphic primitives for rifty: EventEmitter, Buffer, and a node-compatible stream stack.',
  '@riftydev/vfs':
    'Virtual filesystem for rifty: in-memory + OPFS backends with a synchronous mirror.',
  '@riftydev/kernel':
    'Process/scheduling/IPC kernel for rifty: Worker-as-process model over SharedArrayBuffer + Atomics.',
  '@riftydev/net': 'Browser node:net/node:http/node:https/ws + node:sqlite (sql.js) for rifty.',
  '@riftydev/git': 'Git client for rifty: version control over @riftydev/vfs (isomorphic-git).',
  '@riftydev/runtime-js':
    'Node-compatible JS runtime for rifty: CJS/ESM module loader and node: builtins, in a Worker.',
  '@riftydev/runtime-wasi': 'WASI (preview1) runner for rifty: run .wasm guests in a Web Worker.',
  '@riftydev/npm-client':
    'In-browser npm client for rifty: semver, registry, tarball extract, link, install.',
  '@riftydev/isolate-guest':
    "rifty's V8-isolate guest: the node -e runtime bundle and its bridge contract, for custom isolate embedders (unstable).",
  '@riftydev/shell': 'Tiny bash-flavoured shell for rifty, backed by @riftydev/vfs.',
  '@riftydev/ts-language-service':
    'TypeScript language service over the rifty VFS: LSP-shaped diagnostics, hostable in a kernel worker.',
  '@riftydev/terminal': 'xterm.js terminal wrapper for rifty.',
  '@riftydev/service-worker': 'Service Worker preview/HMR routing bridge for rifty.',
  '@riftydev/workbench':
    'Framework-free embeddable development workbench over the rifty browser runtime.',
  '@riftydev/shadow-registry': 'Data tables of in-browser npm package substitutions for rifty.',
};

const dedupe = (a) => [...new Set(a)];

function buildExportsAndEntries(orig, spec) {
  const devExports = {
    ...(orig.exports ?? {}),
    '.': './src/index.ts',
    ...(spec.addExports ?? {}),
  };
  const pubExports = {};
  const entries = {};
  for (const [key, val] of Object.entries(devExports)) {
    if (spec.dropExports?.includes(key)) continue;
    // A built asset (`./dist/…`) is a build output, never a tsup input (tsup cleans dist).
    const asset = spec.assetExports?.[key];
    if (typeof asset === 'string' && asset.startsWith('./dist/')) continue;
    const distKey = key === '.' ? 'index' : key.replace(/^\.\//, '');
    entries[distKey] = val.replace(/^\.\//, '');
    pubExports[key] = { types: `./dist/${distKey}.d.ts`, import: `./dist/${distKey}.js` };
  }
  // assetExports: dev + published static-asset subpaths that are NOT JS entries
  // (no tsup bundling, no .d.ts) — e.g. a vendored JSON the consumer fetches by
  // URL. Same committed path in dev and the published tarball (the file is listed
  // in `files`), unless the build copies it: `{ dev, published }`. Added to both
  // export maps AFTER the JS entries so it never becomes a tsup entry.
  for (const [key, val] of Object.entries(spec.assetExports ?? {})) {
    devExports[key] = val.dev ?? val;
    pubExports[key] = val.published ?? val;
  }
  return { devExports, pubExports, entries };
}

function rebuildPkg(orig, name, spec) {
  const { devExports, pubExports } = buildExportsAndEntries(orig, spec);
  const files = ['dist', ...(spec.extraFiles ?? [])];
  if (existsSync(join(ROOT, spec.dir, 'CHANGELOG.md'))) files.push('CHANGELOG.md');

  const out = {
    name,
    version: VERSION,
    description: orig.description ?? DESCRIPTIONS[name] ?? `rifty ${name}`,
    type: 'module',
    license: 'MIT',
    author: AUTHOR,
    repository: { type: 'git', url: `git+${REPO_URL}.git`, directory: spec.dir },
    homepage: `${REPO_URL}#readme`,
    bugs: { url: `${REPO_URL}/issues` },
    keywords: dedupe([...BASE_KEYWORDS, ...(spec.keywords ?? [])]),
    sideEffects: spec.sideEffects,
    main: './src/index.ts',
    module: './src/index.ts',
    types: './src/index.ts',
    exports: devExports,
    files,
    publishConfig: {
      access: 'public',
      main: './dist/index.js',
      module: './dist/index.js',
      types: './dist/index.d.ts',
      exports: pubExports,
    },
    scripts: { ...orig.scripts, build: spec.build ?? 'tsup' },
  };
  if (orig.dependencies) {
    out.dependencies = { ...orig.dependencies };
    for (const dep of spec.removeDeps ?? []) delete out.dependencies[dep];
  }
  if (orig.peerDependencies) out.peerDependencies = orig.peerDependencies;
  if (orig.devDependencies) out.devDependencies = orig.devDependencies;
  // Preserve stray keys we don't manage (e.g. `// TODO(ADR)` markers), but
  // never resurrect `private` — these packages are deliberately publishable.
  for (const [k, v] of Object.entries(orig)) {
    if (k === 'private') continue;
    if (!(k in out)) out[k] = v;
  }
  return out;
}

function tsupConfig(entries, spec, outDir) {
  // Emit Biome's style: single quotes, object keys unquoted when valid idents.
  const isIdent = (k) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k);
  const entryBody = (selectedEntries, indent = '    ') =>
    Object.entries(selectedEntries)
      .map(([k, v]) => `${indent}${isIdent(k) ? k : `'${k}'`}: '${v}',`)
      .join('\n');
  return `import { defineConfig } from 'tsup';${spec.minifyPageScript ? `\nimport { minifyPageScript } from '../../tools/publishing/minify-page-script.mjs';` : ''}

// Generated by tools/publishing/sync-publish-config.mjs (ADR-0070). Do not edit by hand.
// Bundles each public entry to ESM + a bundled .d.ts in dist/. First-party
// @riftydev/* and declared external deps stay external (not double-bundled).
export default defineConfig({
  entry: {
${entryBody(entries)}
  },
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  target: 'es2022',
  external: [/^@riftydev\\//${(spec.external ?? []).map((id) => `, '${id}'`).join('')}],${outDir ? `\n  outDir: '${outDir}',` : ''}${spec.minifyPageScript ? '\n  esbuildPlugins: [minifyPageScript],' : ''}${spec.noticesLink ? `\n  footer: {\n    js: '${LINK}',\n  },` : ''}
});
`;
}

let changed = 0;
const drift = [];
for (const [name, spec] of Object.entries(SPEC)) {
  const pkgPath = join(ROOT, spec.dir, 'package.json');
  const packageSource = await readFile(pkgPath, 'utf8');
  const orig = JSON.parse(packageSource);
  const { entries } = buildExportsAndEntries(orig, spec);
  const next = rebuildPkg(orig, name, spec);
  const graphs = [['tsup.config.ts', { ...entries, ...spec.privateEntries }]];
  if (spec.partsGraph) {
    const prefix = `${spec.partsGraph}/`;
    const parts = Object.entries(graphs[0][1]).filter(([key]) => key.startsWith(prefix));
    if (parts.length === 0 || !next.scripts.build.includes('tsup --config tsup.parts.config.ts'))
      throw new Error(`${name}: partsGraph '${spec.partsGraph}' needs its entries and its build`);
    for (const [key] of parts) delete graphs[0][1][key];
    graphs.push([
      'tsup.parts.config.ts',
      Object.fromEntries(parts.map(([key, val]) => [key.slice(prefix.length), val])),
      `dist/${spec.partsGraph}`,
    ]);
  }
  for (const [file, graphEntries, outDir] of graphs) {
    const tsupPath = join(ROOT, spec.dir, file);
    const nextTsup = tsupConfig(graphEntries, spec, outDir);
    if (checkOnly) {
      if (!existsSync(tsupPath) || (await readFile(tsupPath, 'utf8')) !== nextTsup)
        drift.push(tsupPath);
    } else await writeFile(tsupPath, nextTsup);
  }
  if (checkOnly) {
    if (JSON.stringify(orig) !== JSON.stringify(next)) drift.push(pkgPath);
  } else await writeFile(pkgPath, `${JSON.stringify(next, null, 2)}\n`);
  console.log(
    `${checkOnly ? 'checked' : 'synced'} ${name} (${Object.keys(entries).length} entr${Object.keys(entries).length === 1 ? 'y' : 'ies'})`,
  );
  changed++;
}
if (drift.length > 0) {
  throw new Error(
    `Generated publish configuration drift:\n${drift.map((path) => `- ${path}`).join('\n')}`,
  );
}
console.log(
  checkOnly
    ? `\n${changed} package(s) match generated publish configuration.`
    : `\n${changed} package(s) synced. Run \`pnpm build:libs\` to produce dist/.`,
);
