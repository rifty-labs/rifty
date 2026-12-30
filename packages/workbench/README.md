# @riftydev/workbench

Framework-free embeddable development workbench for rifty. It owns one browser
runtime authority and exposes finite project, session, run, file, document,
terminal, and preview operations.

## Public surface

- `@riftydev/workbench` — sealed generic Vite workbench.
- `@riftydev/workbench/playground` — first-party neutral project plans and
  lifetime-scoped TypeScript, SCM, archive, catalog, and terminal restoration
  tools.
- `owner-worker`, `kernel-worker`, `node-worker`, `dev-server-worker`, and
  `typescript-worker` — host-resolved deployment entries.
- `no-coi-toolchain-worker` — one-Worker SDK exact-manifest/install-bin entry
  for explicit shared-memory-free mode; package identity is not policy.
  Install/activation code loads on first install or restore.
- `internal/no-coi/*` — internal (no public promise; ADR-0622): the no-COI parts a
  composition imports. `worker` (`startNoCoiWorker({ child, owner })`, the dispatch
  stock's entry calls: each stage loads its realm's module and the dispatch starts it: a child
  module a composition beside its starter, an owner module `start: noCoiOwner(composition)`;
  `child` is the one statement of the child module, the dispatch hands it to `start` too),
  `owner` (`noCoiOwner`, the composition's types),
  `program` (the program core), `shell`, `project-command`, `npm-install`,
  `npm-install-claims`, `native-twins`, and its absence `native-twins-absent`
  (the owner's `twins` and the child's twin hook). A tsup graph of their own
  (`tsup.parts.config.ts`): they share no `dist` file with the entries above.

Controllers, owner transports, worker protocols, and `src/internal/*` are not
public. Browser hosts supply Worker, Service Worker, and WASM URLs; package code
contains no bundler query imports or App policy.

## Static runtime assets

Copy the published `dist/assets/` directory, including all opaque JS chunks:

```js
import { cp } from 'node:fs/promises';

await cp(new URL('./assets/', import.meta.resolve('@riftydev/workbench')),
  'public/rifty', { recursive: true });
```

Use ordinary served URLs in `deployment.workers`: `owner-worker.js`,
`kernel-worker.js`, `node-worker.js`, `dev-server-worker.js`,
`typescript-worker.js`. Set `deployment.serviceWorker.url` to `sw.js`. For SQLite,
set `deployment.wasm.sqlite` to the copied `sql-wasm.wasm`; no host `sql.js`
dependency is needed. Without SQLite, omit `deployment.wasm` (or use `wasm: {}`)
and exclude `sql-wasm.wasm` from the deployed copy. Ordinary Node/Vite programs
start without it; `DatabaseSync` use reports the missing option. Supplied empty
or malformed URLs still fail validation. The optional SDK toolchain URL is
`no-coi-toolchain-worker.js`. The kernel resolves its unhashed `quickjs.wasm`
sibling, and every worker its unhashed `zlib.wasm`, `brotli.wasm`, `node-crypto.wasm`, `http-parser.wasm`, `amaro.wasm`, `node-assert.js`, `node-comparisons.js`, `node-test.js`, `node-domain.js`, `node-glob.js`, `node-members.js`, `node-sockets.js`, `node-websocket.js`, `vm-engine.js`, `module-hooks.js`, `parcel-watcher.js`, `node-source-map.js`, `fs-cp.js`, `node-options.js` and `watch-mode.js` (3.7 KB gzipped, for `node --watch`) siblings, read by a
program's or a git commit's first compression (30 KB gzipped; git works without it), first `node:crypto` key, signature,
cipher or password hash (0.7 MB gzipped), first `.ts` file (1 MB gzipped), first `fs.glob` or `path.matchesGlob` (15 KB gzipped), first `require('assert')` (12 KB gzipped), first `node:test` or `node --test` (49 KB gzipped), first `assert.deepEqual` or `util.isDeepStrictEqual` (6 KB gzipped), first `require('domain')` (4 KB gzipped), first `require('cluster')` or call of `util.MIMEType` and other rare functions (11 KB gzipped), first `node:dgram`, `net.BlockList` or `net.SocketAddress` (12 KB gzipped), first `node:vm` context (11 KB gzipped), first `module.registerHooks()` (6 KB gzipped), first `require('@parcel/watcher')` (3 KB gzipped), first stack under `--enable-source-maps` (7.5 KB gzipped) and first `fs.cp` (4 KB gzipped; a call without its file fails naming it, its URL and what
to do). Copy one complete package build and do not serve these unhashed files with `Cache-Control: immutable` (revalidate or version the asset
directory path). Serve names with a content hash as `Cache-Control: public, max-age=31536000, immutable`:
every process start asks for them, and otherwise waits for the server each time.
No host Worker/SW bundling or builtin aliases.

Serve JS as JavaScript and WASM as `application/wasm`, from a secure context.
Workbench requires cross-origin isolation: `Cross-Origin-Opener-Policy:
same-origin` and `Cross-Origin-Embedder-Policy: credentialless` (or `require-corp`
with compatible resource headers). If SW scope extends above its directory,
set `Service-Worker-Allowed` to the intended scope. Existing deployment URL/scope
options still apply. The packed consumer fixture is a complete copy/serve example.

**A site with a login opens Workbench on a separate site**: another registrable
domain, not another port or a subdomain. Guest code runs on the page's origin, and
its `WebSocket` takes the cookies of the page's user, `HttpOnly` and
`SameSite=Strict` too, to that origin, to its other ports and to the rest of its
domain. `fetch`, `node:http` and `node:net` send none. As a second defence the
site's server checks the `Origin` of each `WebSocket` handshake.

A program's own cookies in the preview are kept by your page, in its memory: a login holds until your page
is reloaded. The program is sent none of your site's cookies by a preview request. `HttpOnly` there hides a
cookie from `document.cookie` only: scripts of your origin can reach what the preview can, so treat it as
one origin with your page.

Custom bundler deployments remain supported only when every worker entry
(`@riftydev/workbench/owner-worker`, `@riftydev/workbench/kernel-worker`,
`@riftydev/workbench/node-worker`, `@riftydev/workbench/dev-server-worker`, and
`@riftydev/workbench/typescript-worker`) is built in **one shared ESM splitting
graph** so every worker realm evaluates a single copy of
`@riftydev/{io,vfs,kernel,runtime-js,net}`. Per-entry worker bundling
(independent bundles per worker entry) duplicates runtime singletons and is
refused at child bootstrap with:
`two copies of the rifty runtime in one worker realm: bundle all worker entries in one ESM splitting graph, or use the published dist/assets`.
Most consumers should copy the prebuilt `dist/assets/` directory above instead
of maintaining a custom worker build.

For QuickJS-backed Node children in a custom splitting build, wrap
`@riftydev/workbench/kernel-worker` by publishing the QuickJS `.wasm` URL under
`QUICKJS_WASM_URL_ENV` (from `@riftydev/runtime-js/install-process`) before
statically importing `@riftydev/workbench/kernel-worker`; using the sealed
kernel entry directly leaves browser QuickJS asset resolution unconfigured
(ADR-0352). The files read on first use (`zlib.wasm`, `brotli.wasm`, `node-crypto.wasm`, `http-parser.wasm`, `amaro.wasm`, `node-assert.js`, `node-comparisons.js`, `node-test.js`, `node-domain.js`, `node-glob.js`, `node-members.js`, `node-sockets.js`, `node-websocket.js`, `vm-engine.js`, `module-hooks.js`, `parcel-watcher.js`, `node-source-map.js`, `fs-cp.js`, `node-options.js`, `watch-mode.js`) need a step only where your bundler
does not emit `new URL('./file', import.meta.url)` as an asset (Vite's and webpack's builds do; the
dev servers of Vite 5 and 7 do not for a pre-bundled worker, `@riftydev/sdk` README has their lines):
copy these twenty of `@riftydev/runtime-js/dist` beside the emitted worker files, or set
`globalThis.__RIFTY_ASSETS_URL` in the worker to the absolute URL of the directory that has them (ADR-0640). In the rifty source repository (not inside the npm tarball),
`tools/publishing/build-workbench-assets.mjs`,
`tools/publishing/workbench-kernel-asset.ts`,
`tools/publishing/workbench-kernel-start.ts` (the published `kernel-worker.js`: it loads the
kernel with `import()`, so Chromium keeps its compiled code between process starts), and
`apps/playground/build/workbench-workers-plugin.ts` are the source examples
(with `apps/playground/src/workers/quickjs-kernel-worker-host.ts` for unbundled
Vite dev).

See ADR-0263 and ADR-0282.

## Scoped preview

Both entrypoints accept `deployment.previewPrefix`. For a page under `/sandbox/`,
copy the published SW to `/sandbox/sw.js`, set `deployment.serviceWorker` to
`{ url: '/sandbox/sw.js', scope: '/sandbox/' }`, and select
`previewPrefix: '/sandbox/p/'`. Advertised iframe URLs then use
`/sandbox/p/<port>/`; ordinary guest asset, API and HMR URLs stay unchanged.
The copied SW's own directory permits this scope without a root allowance.

An explicit prefix is an absolute pathname within the selected SW scope. Dot
segments and Unicode/spaces normalize; query/fragment, backslash, ASCII controls
and encoded separators reject before deployment effects. The host must serve
the same copied SW bytes with its query intact: Workbench appends reserved
`__rifty_preview_prefix` while preserving existing opaque query bytes. A reserved
key collision rejects. The actual controller must prove the selected prefix.

Omission keeps `/preview/` and the original SW URL, including existing narrow
scope deployments that do not open preview. Initial iframe navigation must be
inside SW scope; this option does not rewrite new out-of-scope document
navigations. See ADR-0409 and the packed consumer's `sandbox/` entry.

## Several servers in one project

`run().ready` resolves with the first port proved to answer, whatever it answers: of a page and an API opened
by one `npm run dev`, usually the API's, as it opens first; of two opened at once, usually the lower, asked
first. A port that does not answer holds up no other. `ready` does not wait for a page: a project of an API
alone would wait for nothing. The host that shows a page chooses it from `session.previews`, the open ports as
`ready` gives one (`{ port, url }`). A `node-server` Playground plan whose `dev` script is `node <entry>` is
ready at its own `port` and lists it alone while it is open; of several `vite preview` runs the list has the
newest's port.

```js
const stop = session.previews.subscribe((previews) => {
  const page = previews.find(({ port }) => port === 5173);
  if (page) frame.src = page.url;
});
```

The listener gets the list at once and at each change; `snapshot()` reads it. The session's close empties the
list, and both throw `ClosedHandleError` from then on. A host that does not know the
port asks each `url`: a page answers 2xx or 3xx with `text/html`. A page's first answer may take long (Next
compiles it then), so no answer yet is not "no page".

## Operation budgets

Both entrypoints accept these `deployment` options, in milliseconds:

| Option | Omitted default | Bounds |
|---|---|---|
| `ownerStartupTimeoutMs` | 30,000 | Owner readiness, including storage mount/preload/catalog; each storage proof step uses the same budget. |
| `projectFileCommitTimeoutMs` | 60,000 per phase; durability acknowledgment 35,000 | File reflection/durability after an applied result, plus its durability acknowledgment and explicit recovery wait. |
| `playgroundRequestTimeoutMs` | 60,000 | Playground SCM/archive/durability/close requests, measured from request send. |
| `ownerOperationSilenceTimeoutMs` | 60,000 | Catalog and other owner-operation silence; real durability progress rearms it, ordinary traffic does not. |
| `previewProbeTimeoutMs` | 3,000 | SW control and advertised-preview HTTP proof; independent of operation budgets. |

Values must be finite numbers, greater than 0 and at most 2,147,483,647. Positive
fractions round upward. Invalid values reject before deployment effects. For
example, a slow host can set startup 90,000, file 95,000, Playground 100,000 and
owner silence 105,000 without patching package output.

Startup measurement begins after lease/SW control admission. File waits before
an applied acknowledgment retain their existing settlement semantics. Tools
that require pending document saves wait for them before sending their request.
These options are not global open/close or guest execution time limits; physical
exit observation still has its independent 30,000 budget. Snapshot acquisition
retains its existing read/byte limits, and TypeScript/PTY policies are unchanged.

An explicit file budget also replaces its shorter 35,000 acknowledgment wait.
The shared native OPFS report wait uses the largest explicit startup/file/
Playground/owner-silence override; with none supplied it stays 30,000. Preview
budget is excluded. This shared value is captured per owner storage instance;
individual outer budgets keep their own start/reset rules.

A timeout never proves that an admitted mutation did not apply. Existing
applied/unknown results remain, mutations are not retried, and late completion
cannot rewrite a settled rejection. Native OPFS reporting timeout keeps the
physical write's lane/path fence until it finishes; late success can heal its
failure report. Owner-silence expiry retains the existing owner termination
policy. See ADR-0410/0360/0358.

## Persistent storage

Set `storage: { persistence: 'required', namespace: 'my-workbench' }` to mount
one OPFS directory as the Workbench root. Both entrypoints support it. All
project, catalog, cache and proof paths stay inside that directory; guest paths
stay unchanged. New selections have no old projects; existing selections retain
their files. Close Workbench before switching; the origin-wide owner lease
still permits one Workbench at a time.

Omit `namespace` to use the historical origin root. No migration or clearing.
The name is one literal component: no empty/blank value, NUL, slash, backslash,
`.` or `..`; other characters and spaces are preserved. Valid ephemeral mode
creates no OPFS directory. Namespace open/proof failures reject required storage
or appear in preferred storage's fallback reason. This is storage addressing;
host-owned storage remains the host's responsibility. After a root is acquired,
preload read failure rejects both required and preferred storage; it cannot
open an empty memory project instead. See ADR-0402/0411.

## Persistence policy

Workbench and an SDK toolchain sandbox running on the same origin need distinct
`storage.namespace` values. Both omitted selects the same origin root; its
exclusive replica writer guard rejects the second writer with `OpfsPreloadError`
(`writer is unavailable or already occupied`), including under `preferred`
(ADR-0425). Separate namespaces do not lift the origin-wide Workbench lease.

`storage.persistence` is `required | preferred | ephemeral` (ADR-0263). An
embedder whose source of truth lives outside the browser (every open
re-materializes from a definition: baked snapshot, archive, remote tree)
should pass `ephemeral`: OPFS is never opened or proven, so open pays only
fetch + prepare + apply and reopen is the same open again; nothing survives a
reload. `required`/`preferred` are for projects whose edits must survive
reload. Both use a checksum-validated segmented OPFS replica; every writer shares
its persistence barrier, and reopen validates the full image before readiness.
Durability is promised at barriers (a durability acknowledgment, project close,
owner shutdown). A guest `fsync` is no barrier (ADR-0682, as ZFS
`sync=disabled`): answered in the call; the writes before it go in the next
spaced batch, an install's hold notwithstanding — one batch interval after the
previous admission, plus the commits it queues behind. After a failed save it
waits for the drain before it (`EIO` if that save was of the file or a
directory above it), the lost writes go again with each next batch until one
lands, and after `k` refused commits in a row the next waits min(100 ms ·
2^`k`, 3.2 s). A kill before it lands reopens at an earlier state in order (a guest
database loses its last transactions, not its consistency). Without a barrier, OPFS commits are spaced 100 ms
apart (ADR-0643): a write after a quiet 100 ms is admitted into a commit as
before, one sooner after the last admission when 100 ms have passed since it,
on the owner's timer (a busy event loop or a throttled or frozen background tab
delays it), or when the commit then
running lands if that is later; it is on OPFS when its own commit lands. A tab closed,
reloaded or crashed before that reopens without those writes, at the last
committed state, never a torn file (a child's write over 256 KiB crosses in
pieces and may land in part). A finished command is not a barrier
(ADR-0261), but it admits what it wrote at once: back at the prompt, its writes
are in the commit in flight or queued right behind it.
Neither mode lifts
cross-origin isolation for Workbench: guest `readFileSync` blocks on the SAB
sync ring. The no-COI SDK toolchain Worker uses the same OPFS pair without
it (ADR-0372). Reopening a starter: call `catalog.createScratch` only when the
catalog snapshot has no scratch for that starter; otherwise `activate` it. A
clean same-starter `createScratch` reseeds the whole tree by contract
(ADR-0278), which on a large tree costs more than a cold open.

Legacy per-file v1 projects are excluded; their native bytes remain untouched.
The existing health snapshot reports `degraded/storage-layout` with
`recovery: 'none'` for legacy exclusion or corrupt-data cold restoration. It
names the loss without offering a retry that cannot recover those bytes.
The notice survives project switches and repeats on reopen until a complete
current project record exists. Opening progress remains available (ADR-0432).

## Orphan Scratch recovery

When `catalog.createScratch()` finds Scratch files without a catalog reference
or valid recovery journal, it first retains ordinary bytes, then creates the
requested fresh Scratch. Retained data survives persistent reopen. A failed
preservation keeps the original; a later fresh-creation failure keeps the
committed retention. Malformed journals remain preserved and report an error.

```js
for (const { id } of await workbench.playground.catalog.listRetainedScratch()) {
  const recoveryJson = await workbench.playground.catalog.exportRetainedScratch(id);
}
```

These calls need no live project session and do not consume retained data.
The `rifty-scratch-recovery` JSON envelope carries relative paths, empty
directories and base64 file bytes, including `node_modules`, build output and
Git. Workbench private metadata and install claims are excluded; downloaded
bytes carry no runnable project identity or install trust.

Export bounds:16 MiB/file,32 MiB decoded total,48 Mi UTF-16 JSON units,
10,000 files,20,000 visited entries,256 path segments. Overflow rejects while
retained storage remains intact. Preservation copies files independently of
these export allocation limits. See ADR-0406/0407.


## Guest CPU count

Guest programs see `min(host logical cores, maxCpus)` CPUs: `os.availableParallelism()`,
`os.cpus().length` and `navigator.hardwareConcurrency` agree, in every program, child process
and `worker_threads` Worker. Omission keeps 4, so a pool sized by cores (pnpm's: cores − 1) does
not start a cold Web Worker per host core. `maxCpus` caps, never inflates: a value above the
host's count reads the host's. Any positive integer; anything else rejects before deployment
effects. Both `openWorkbench` and `openPlaygroundWorkbench` take it at the top level. See ADR-0629.

## Show the first install in the run terminal

By default, core `openProject` installs packages before returning. To show a new
project's live install, pass `packageAcquisition: { registryUrl: '/npm-registry', installOnRun: true }`
to `openWorkbench`. Attach immediately after starting the run.

```js
const project = await workbench.openProject(definition);
const run = project.run();
const detach = run.terminal.attach((chunk) => terminal.write(chunk));
```

Call `detach()` when the view closes. The runtime starts only if `npm install` succeeds.
After a failed or interrupted install, await `run.close()` and call `project.run()` to retry.
A manual `npm install` or `npm ci` entered directly in a project terminal also counts.
Wait for it to finish successfully at the project root, including any enabled lifecycle
scripts, before calling `project.run()`. Installing inside an npm script such as
`npm run setup` leaves the first install pending, as does adding or removing individual
packages. Later runs skip a completed install while storage saves it.
If storage refuses it, the next run tries again.

Reopening uses the usual saved-project restore rules, even if you closed before running.
The option applies to rifty's npm, including fallback mode. Original npm and Playground
keep their own install behavior. Snapshot-only rejects the option (ADR-0695).

## Original npm and npx (provisional)

For a fresh project in Chromium, pass `npmImageUrl: '/assets/npm-11.21.3.bin'`
to `openWorkbench` or `openPlaygroundWorkbench`. Serve the matching
`dist/assets/npm-11.21.3.bin` as binary on the same origin. The first command
or completion in a project session downloads and verifies it for all terminals.
A failed or cancelled download runs no command. The next invocation can retry. Omission keeps the built-ins and
requests no image.

The terminal and child shells resolve npm and npx on PATH. The image and its
links are read-only. Other globals under `/usr/local` live in the project's
private storage. Keep `publicProjectRoot` outside that prefix. Set
`packageAcquisition.registryOrigin` and `registryUrl` for proxied registry
traffic. A loopback proxy requires a non-loopback registry origin. For offline
commands, keep registry mode, serve the asset locally and use npm’s `--offline`
option. Snapshot-only mode requires a client snapshot for a fresh project.

Plain Workbench defers installation from project open to the terminal used by
`project.run()`. You can also type `npm install express` yourself. The host
installer is disabled in this mode. Project open refuses snapshot application
and existing npm-client install stamps because `npm ci` could partially
remove a protected tree. Use a new project without a snapshot. Original npm does no
native package substitution.

### Keep rifty's npm, add the rest

`npmImageMode: 'fallback'` beside `npmImageUrl` leaves installs, snapshots and native
package substitution to rifty's npm. The original npm answers what rifty's does not have:
`ls`, `view`, `outdated`, `audit`, `config`, `pkg`, `pack`, `init`, `create`, `npm run` with
no name or with other options, `npx` of a package that is not in the project. The first such
command downloads the image; if that fails, only that command fails. Commands that would
change the installed tree behind rifty's record of it (`update`, `dedupe`, `prune`, `rebuild`,
`link`, `audit fix`) are refused by name, with what to run instead.

A program finds the same `npm`: `exec('npm run build')`, `spawn('npm', …)`, `npm_execpath`.
Its `npm install`, `ci` and `uninstall` are the terminal's, in the program's directory, so
`npx create-…` packages install what they make. Omission is `'replace'`, the mode above. See
ADR-0650.

### Use pnpm in the terminal

With original npm enabled, a registry configured and `deployment.wasm.sqlite` set
(pnpm's store uses `node:sqlite`), run this once per persistent Chromium Workbench
project.

```sh
npm install -g pnpm@11.5.2
```

You can now type `pnpm add express`. The global install and project dependencies
survive closing and reopening the project.

Package commands run through pnpm’s default `#!/bin/sh` launchers, no setting needed. For
example, with semver 7.8.4 installed, a package script containing `semver 1.2.3`,
`pnpm exec semver 1.2.3`, `./node_modules/.bin/semver 1.2.3`, `pnpm dlx semver 1.2.3` and
`pnpx semver 1.2.3` all print `1.2.3`.

**Prefer 11.5.2 to 11.29.1 (`latest-11`).** 11.29.1 installs the same way and runs
`pnpm add express`, but:

- `pnpm run <script>` exits 1 for every script: pnpm puts a `trap` command before it
  ([shell builtins](../../docs/backlog/shell/missing-posix-builtins.md)).
- `pnpm dlx` and `pnpx` exit 1: pnpm gives the program `NODE_OPTIONS=--import=data:…`,
  and `data:` modules do not load yet. `pnpm exec` and a direct `./node_modules/.bin/<name>` work.

Other limits:

- pnpm copies files that Node hard-links from its store
  ([hard links](../../docs/backlog/runtime-js/fs-hard-links.md)). Contents match.
- `pnpm approve-builds` exits 1: interactive prompts are not supported yet.
  Decide install scripts with `allowBuilds` in `pnpm-workspace.yaml` instead.
- The no-COI SDK cannot run pnpm. Even `pnpm --version` stops at
  `node:sqlite` in the child.

## Registry policy

Both Workbench entrypoints accept `packageAcquisition: { mode: 'snapshot-only' }`.
Omit registryUrl and Eddy configuration. Fresh projects require a compatible
snapshot; a needed missing/corrupt snapshot rejects with its reason before
startup (a core `openWorkbench` project opens without its packages instead, ADR-0635).
Valid saved projects still ignore unused new snapshots. Explicit
`npm install` can replay available lock/cache bytes; required missing bytes fail
without registry/Eddy requests. Local scripts and installed bins remain usable.
Snapshot replay cache carries substitution acquisitions; full npm installs may
need other tarballs.

Existing `{ registryUrl, eddy? }` configuration keeps registry acquisition;
`mode: 'registry'` is optional. This policy does not block guest application
network access. The producer still uses the CI environment's registry.

Set `packageAcquisition.registryOrigin` beside `registryUrl` to route guest
HTTP(S) requests for one public origin through that base, resolved on the page.
Use an absolute HTTP(S) origin without credentials, path, query or fragment.
Omit the option for direct fetch under CORS. Guest URLs stay unchanged.
The route accepts GET, HEAD and audit POST under `/-/npm/v1/security/`.
It buffers audit uploads, omits browser credentials and referrer, and refuses
credential headers and redirects.

`npm install` sends the keys of `.npmrc` (`//host/:_authToken` and the like) from the page to
the project's own registry, never to `registryUrl`; that registry has to allow the page and the
`authorization` header by CORS. In Chromium before 119 the key goes where that registry
redirects: the browser takes it along. There, use such keys only with a registry whose redirects
you trust (compat: Registries and keys).

## Dependency snapshot production

Node22+; only installed packages are needed. Supply a registry accessible to the
CI environment and an npm v2 or v3 lockfile. No builder credential manager or new
package compatibility is implied.

```js
import { readFile, writeFile } from 'node:fs/promises';
import { produceDependencySnapshot } from '@riftydev/workbench';

const result = await produceDependencySnapshot({
  templateId: 'my-project',
  packageJsonText: await readFile('package.json', 'utf8'),
  packageLockText: await readFile('package-lock.json', 'utf8'),
  registryUrl: process.argv[2],
});
await writeFile('dependencies.tar.gz', result.archive);
await writeFile('dependencies.json', JSON.stringify({
  snapshotId: result.snapshotId,
  installArtifactIdentity: result.installArtifactIdentity,
}));
```

Ordinary tar lists/extracts `payload/package.json`, `payload/package-lock.json`
and `payload/node_modules/`. `rifty/manifest.json` and `rifty/replay-cache/` are
control data, never project files. SnapshotId hashes decoded tar; gzip delivery
with or without HTTP Content-Encoding works. Legacy v3 JSON/gzip remains readable.

Install scripts, the packages' and the project's, do not run, as with
`npm ci --ignore-scripts`: what a script would generate is not in the snapshot.

Set `profile: 'frozen'` for prepared environments that build installed dependencies
as is, without reinstalling. Frozen v5 omits replay archives; the prepared payload stays
intact. Default (or `profile: 'replay'`) retains v4 exact replay closure/SRI.
Updated readers accept both; older readers reject frozen before application.
Frozen adds no install ban or offline reinstall guarantee. On a cold shared cache with the
lockfile kept, install fetches each substituted pin's tarball exactly as the lockfile records it
(`resolved`, integrity checked; no metadata, lockfile unchanged). When the registry cannot serve
it (here a 404), Vite 7.3.6's substituted `esbuild` makes terminal `npm install` print:

> npm: EBROKENLOCK: package-lock.json installs esbuild@0.28.0 from its substitute esbuild-wasm@0.28.0 (shadow recipe rifty.shadow-substitution.esbuild.v2), but the tarball cache holds no intact copy of it. Downloading it from https://registry.npmjs.org/esbuild-wasm/-/esbuild-wasm-0.28.0.tgz failed (Failed to fetch tarball https://registry.npmjs.org/esbuild-wasm/-/esbuild-wasm-0.28.0.tgz: 404). The lockfile is unchanged: run install again once that URL serves the tarball. If it no longer will, delete package-lock.json and run install again: it re-resolves through the registry, and installed versions may change.

`toolchain.install` rejects with the same text without `npm: `. The exact-reinstall route:
ADR-0547 §Consequences.

For Brotli, pass `encoding: 'br'` to the same call and save `archive` as
`dependencies.tar.br`. `contentEncoding` is `'br'` or `'gzip'`; omitted
`encoding` keeps gzip. Both representations decode to identical TAR and
snapshotId. The producer works in Node and Chromium; Brotli lazily loads its
bundled WASM encoder (about 1.36 MB JS), with no codec/asset supplied by the
caller. Quality 11 encoding measured about 2.2–2.9 s/MiB of TAR in Node on the
Vite fixture (i5-13600KF at load average 3–16; host- and load-dependent). It runs on the caller's thread in steps
with a posted-message turn between them: the longest hold is one encoder metablock,
about 6 s on the Vite fixture (i5-13600KF, Node 24), not the whole encode. A browser
UI still stutters that long; run browser production in a Worker. Concurrent calls
are safe among themselves; other code in the same realm loading `brotli-compress`
cold at the same moment can break a running encode (ADR-0546). Codec/registry
failures reject.

Host Brotli as an **HTTP representation of TAR**, not an undecoded download:

```http
Content-Type: application/x-tar
Content-Encoding: br
Content-Length: <archive.byteLength>
Vary: Accept-Encoding
```

Generate both variants from the same manifest/lock/template. Configure your
server/CDN's standard Accept-Encoding negotiation (including quality values
and explicit exclusions): select Brotli when accepted, gzip when accepted
otherwise, and identity TAR or 406 when neither is acceptable. For gzip use
`Content-Encoding: gzip` and that representation's own length. Do not double
compress either artifact. Workbench's `assetUrl` points at the negotiated TAR
resource; the browser decodes HTTP before Rifty checks identity and parses TAR.

Cache variants separately by Accept-Encoding; keep `Vary` on negotiated
responses, use representation-specific ETags, and immutable/versioned URLs
when serving long-lived cache entries. A snapshotId hashes decoded TAR and
is not a strong ETag for different encoded byte streams. On mutable URLs use
revalidation and replace metadata/representations consistently. Host/CDN setup
belongs to the embedder; verify gzip-only and Brotli clients against deployment.

Raw `.tar.br` without `Content-Encoding: br` is unsupported and fails snapshot
identity; renaming the file does not decode it. Gzip files without the header
retain existing magic-byte support. No guest `node:zlib` support is implied.

The producer uses the shared canonical manifest spelling without changing its
JSON values. Use the emitted `payload/package.json` bytes when supplying raw
files to a neutral `npm-dev-server` Playground plan; its snapshot descriptor is
`{snapshotId, assetUrl, templateId}`. Preset factories may add policy defaults;
bake the final requested manifest. The packed consumer fixture demonstrates the
public bake → Node reference → browser restore path.

Ordinary output identities must match caller lock pins. Attested native-to-WASM
materialization, fixed source acquisition and bundled children use existing
installer policy. Declared same-version companions, such as Rollup's WASM
companion, are allowed at their verified installed paths; existing companion
pins remain exact. Other new ordinary identities/paths fail before an artifact
is returned. Canonical npm tarball URLs use the configured registry proxy; other pinned
resolved URLs retain their location. Compressed and decoded archives keep the
existing 128 MiB limit.

Playground snapshot plans default to `initial-deployment-only`. After initial
admission, existing saved files win even when the host supplies another
snapshotId; unused asset bytes are not fetched. Missing/pending/incompatible
install claims do not block files, terminals or independent Node commands.
Dependency/adapter errors appear at use; explicit `npm install` can finish an
interrupted install. Own storage recovery and snapshot commit guarantees remain.
Explicit catalog Reset still reseeds the whole project (ADR-0415).

For a selected update, define/open the project with:

```js
firstMaterialization: {
  kind: 'snapshot',
  snapshot: { snapshotId, assetUrl, templateId },
  application: { mode: 'apply-snapshot', conflict: 'overwrite' },
}
```

Producer payloads include the existing Vite and native-adaptation preparation.
An older snapshot missing that preparation is rejected before explicit apply
with a rebake reason; legacy initial restore remains supported (ADR-0412).

Apply evaluates every request, including repeated snapshotId. Its default
conflict policy is `error`: `SnapshotApplicationConflictError.conflictingPaths`
contains project-rooted paths, with no partial payload writes. Equal bytes and
compatible directories coexist. `overwrite` replaces conflicting targets;
untargeted source and local dependency files remain. Metadata/replay cache stays
outside the project payload. See ADR-0394.

### First-install lockfile

`firstMaterialization: { kind: 'install', lockfile }` supplies npm
`package-lock.json` text (lockfileVersion 2 or 3) for the project's FIRST install
only; it is not part of the definition identity. Define throws a `TypeError`
unless `packages[""]` dependency sections equal the final `package.json`
exactly (npm would silently re-resolve a stale lock). Open writes it to the
project root before the boot `npm install`, which replays it; reopening an
installed project with a lockfile throws. In original npm mode, open refuses
a supplied lock if npm’s hidden `node_modules/.package-lock.json` exists. Without
that marker, open only creates a missing lock or reuses byte-identical input.
It never overwrites an existing lock or follows a lockfile symlink. See ADR-0586.

## Sites without CORS

A browser reads no answer of a site that does not allow it: GitHub's archives
(`npm create nuxt`, `degit`) and git, `ui.shadcn.com/init`. Name a proxy of yours and the sites it is for:

```ts
const workbench = await openWorkbench({
  // …
  corsProxy: {
    url: '/cors-proxy',
    origins: ['https://github.com', 'https://codeload.github.com', 'https://api.github.com'],
  },
});
```

A program's request to `https://codeload.github.com/a` then goes to `/cors-proxy/codeload.github.com/a`.
The option has no default. The proxy

- passes on the method, the body and the headers `Accept`, `Content-Type` and `Git-Protocol`;
- answers with the site's status, headers and body, but no `Set-Cookie`: on the page's origin that would be your cookie;
- on another origin than the page's allows any origin and answers the preflight for any header (`giget` sends
  `X-GitHub-Api-Version`);
- writes a `Location` to `https://<host>/<path>` as `<url>/<host>/<path>`;
- refuses hosts not on its own list: anyone can call it, not only rifty;
- sends a `User-Agent` (`api.github.com` wants one);
- on the page's own origin adds `content-security-policy: sandbox`: a page of another site must not run as yours.

Only reads go there: `GET`, `HEAD`, a git fetch. Other requests, and one with a login (`Authorization`,
`Private-Token`, `X-Api-Key`, …), go straight to the site. The proxy gets neither these nor cookies nor the referrer. For a private repository use `RIFTY_GIT_CORS_PROXY`, which goes first. See ADR-0742.

## Git over a CORS proxy

Use a trusted smart-HTTP proxy. It can see the repository login.
With `openPlaygroundWorkbench`, seed new terminals when opening the project.

```ts
const project = await workbench.openProject(definition, {
  initialTerminalState: { cwd: '/', env: { RIFTY_GIT_CORS_PROXY: 'https://proxy.example' } },
});
```

With either Workbench entrypoint, set it for one terminal before running git there.

```ts
const terminal = project.terminals.open();
await terminal.run('export RIFTY_GIT_CORS_PROXY=https://proxy.example').exitCode;
```

A command prefix overrides the session. An empty value disables the proxy.
Clone saves the address without its login in `http.corsProxy` for later fetches.
If the proxy requires a login, supply it again on each command.

## Projects whose packages are not restored

`openProject` resolves when the project's files are readable. If its packages cannot
be restored, the files, `package.json`, `package-lock.json` and any old `node_modules`
stay as saved, and `workbench.health` says why:

```js
const issue = workbench.health.snapshot().issues.find(({ scope }) => scope === 'packages');
if (issue) showNotice(issue.summary);
```

Causes: a lock written by a rifty with another substitution catalog (usual after an
upgrade), a broken lock or manifest, an unreachable registry, a range no version
satisfies, storage that refuses the write. When storage runs out while the packages are
being written, they work in this session only and the old `node_modules` may be gone from
disk; your own files stay. The summary names the way out, for a lock
from another catalog `rm -f package-lock.json && npm install` in a project terminal;
installed versions may change, so the Workbench never does it by itself. An open writes none
of your files except the `package-lock.json` of an install it completed; if that file or
`package.json` is a symbolic link, it installs nothing. The issue clears when storage keeps an `npm install`, its lock included.
Until the project is reopened, `project.run()` runs `npm install` before the dev server, in
the run terminal (ADR-0635).

## Opening progress

`workbench.health` reports optional `projectOpen` before a session exists:

```js
const unsubscribe = workbench.health.subscribe(({ projectOpen }) => {
  if (projectOpen?.persistence) {
    const { persisted, total } = projectOpen.persistence;
    console.log(`Saving ${persisted}/${total} operations`);
  }
});
```

Counts describe one real persistence drain, not files/bytes or whole-open percent.
A completed drain can precede further preparation. `projectOpen` disappears when
the open settles or the owner closes/fails; unrelated drains are excluded (ADR-0413).
