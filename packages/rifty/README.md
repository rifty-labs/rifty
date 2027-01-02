# @riftydev/sdk

The one-install front door to **rifty** — a browser-based, Node-compatible
runtime + WASI runner. `npm i @riftydev/sdk` pulls in the whole `@riftydev/*` stack and
gives you a framework-free `createSandbox()` to boot it in one call.

> rifty is a pet project exploring how WebContainers-like systems work. It runs
> JavaScript and `.wasm` guests inside Web Workers over a virtual filesystem. See
> the [repo root README](https://github.com/rifty-labs/rifty#readme) for the
> full picture, the runtime model, and current compatibility.

## Requirements (read this first)

The full rifty runtime needs a **cross-origin isolated** page (so
`SharedArrayBuffer` + `Atomics` are available) and module Workers. Serve your
app with:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp   # or: credentialless
```

The explicit shared-memory-free toolchain mode below runs in an existing
headerless page; threaded-WASM toolchains remain a loud named gap.

Browser versions per mode and persistence, with executed evidence: the
[browser support matrix](https://github.com/rifty-labs/rifty/blob/main/docs/public/compat/browsers.md).

`createSandbox()` cannot ship host wiring for you. Consumers still own:

- COOP/COEP headers for cross-origin isolation.
- A bundler-emitted runtime Worker URL. With Vite, import
  `@riftydev/runtime-js/worker?worker&url`, set
  `worker: { format: 'es' }`, and pass the returned URL to `createSandbox()`.
  Because the host imports that entry, list `@riftydev/runtime-js` as a direct
  dependency.
- A direct `@riftydev/service-worker` dependency and a bundled same-origin
  `sw.js` built from its `/sw` entry when preview routing is enabled.
- Same-origin WASM assets when sqlite/WASI guests are used.

Those bits belong in app/template config, not the SDK facade. Future starter
templates should own that host wiring. `checkCapabilities()` only reports current-realm
API presence; it cannot prove permission, CSP, Worker storage or successful boot.

Cross-origin isolation enables the browser capabilities rifty needs; it does not
turn guest code into safely hostile code. Current host controls are lifecycle
controls such as `sandbox.dispose()` and Worker kill/terminate paths, not hard
CPU, memory, spawn, or egress quotas. See the
[trust model](https://github.com/rifty-labs/rifty/blob/main/docs/public/trust-model.md)
for the current boundary.

**A site with a login opens rifty on a separate site**: another registrable
domain, not another port or a subdomain. Guest code runs on the page's origin. Its
`WebSocket` takes the cookies of the page's user, `HttpOnly` and `SameSite=Strict`
too, to that origin, to its other ports and to the rest of its domain; in a sandbox without
`toolchain` its `XMLHttpRequest` and `EventSource` take them as well. `fetch`, `node:http` and
`node:net` send none. As a second defence the site's server checks the `Origin` of
each `WebSocket` handshake.

A program's own cookies in the preview are kept by your page, in its memory: a login holds until your page
is reloaded. The program is sent none of your site's cookies by a preview request. `HttpOnly` there hides a
cookie from `document.cookie` only: scripts of your origin can reach what the preview can, so treat it as
one origin with your page.

For active checks of COI Workbench and the non-COI Workbench toolchain, see
[`checkSandboxSupport`](https://github.com/rifty-labs/rifty/blob/main/docs/public/sandbox-support.md).
The generic SDK sandbox is a different composition; `checkCapabilities()` stays synchronous.

## Agent in an existing no-COI app

Copy the [reference host](https://github.com/rifty-labs/rifty/blob/main/tests/integration/fixtures/workbench-vite-consumer/src/host.ts)
and connect your copied Workbench assets, namespace/root, model catalog/endpoint,
optional registry, policy values and render callbacks. It uses the public
SDK/agent APIs, built-in transport and transcript reducer; no bundler plugin or
runtime service worker. This private application recipe is also the benchmark's
no-COI composition, not a published SDK entrypoint.

For initial preparation, `prepare({snapshot, files})` explicitly applies the
snapshot before writing supplied sources; `install:{registryUrl}` optionally
installs from the prepared manifest. SDK snapshot conflicts remain visible.
For saved reopen, call `host.call(() => host.sandbox.toolchain.open({cwd: root}))`
without preparing the initial snapshot/files again: saved edits and dependencies
remain. See the [complete recipe and proof](https://github.com/rifty-labs/rifty/blob/main/tests/integration/fixtures/workbench-vite-consumer/README.md).

The reference host stores no applied snapshot identity, never selects force and
owns no deployment/reconciliation policy (ADR-0490). Initial preparation is not
an idempotent open operation; explicitly supplied files are written each time.
Agent turns use `host.agent`; `host.call` serializes only the app's own calls.
An app action overlapping the agent may receive typed busy; retry after the turn.

## Install

```bash
npm i @riftydev/sdk @riftydev/runtime-js @riftydev/service-worker
```

`@riftydev/sdk` remains the API front door; the direct runtime and service-worker
dependencies make the host-owned entry imports explicit and portable across
package managers.

## Boot a sandbox

```ts
import runtimeWorkerUrl from '@riftydev/runtime-js/worker?worker&url';
import { checkCapabilities, createSandbox } from '@riftydev/sdk';

async function main(): Promise<void> {
  // Passive presence only; createSandbox still reports actual startup failures.
  const caps = checkCapabilities();
  if (!caps.sufficient) {
    document.body.textContent = caps.summary;
    return;
  }

  const sandbox = await createSandbox({
    // resolved by YOUR bundler; createSandbox cannot infer host worker assets
    workerUrl: runtimeWorkerUrl,
    // optional; defaults to '/sw.js'. Must be bundled from
    // '@riftydev/service-worker/sw' and served same-origin for preview routing.
    serviceWorkerUrl: '/sw.js',
  });

  try {
    sandbox.runtime.on((e) => {
      if (e.type === 'stdout') console.log(e.chunk);
    });
    await sandbox.runtime.eval('console.log("hello from a Worker")');
    await sandbox.fs.writeFile('/workspace/hello.txt', 'hello');
    console.log(await sandbox.fs.readFile('/workspace/hello.txt', 'utf8'));

    console.log(sandbox.vfs.backend); // 'opfs' | 'memory'
    if (sandbox.swError) console.warn('preview unavailable:', sandbox.swError);
  } finally {
    sandbox.dispose();
  }
}

void main();
```

### Headerless toolchain

Install `@riftydev/workbench`, bundle its
`@riftydev/workbench/no-coi-toolchain-worker` entry as a module Worker, then:

```ts
const sandbox = await createSandbox({
  requireCrossOriginIsolation: false,
  toolchain: { workerUrl: toolchainWorkerUrl },
  storage: { namespace: 'my-project', persistence: 'required' },
  startupTimeoutMs: 30_000,
});
await sandbox.fs.writeFile('/project/package.json', manifest);
await sandbox.toolchain.install({ cwd: '/project', registryUrl: '/npm-registry' });
await sandbox.toolchain.runBin({
  cwd: '/project',
  binPath: '/project/node_modules/.bin/vite',
  args: ['build'],
});
const resident = await sandbox.toolchain.startBin({
  cwd: '/project',
  binPath: '/project/node_modules/.bin/vite',
  args: ['--host', '127.0.0.1', '--port', '5174', '--strictPort'],
  port: 5174,
});
const previewIframe = document.querySelector('iframe[data-rifty-preview]');
if (!(previewIframe instanceof HTMLIFrameElement)) throw new Error('preview iframe missing');
previewIframe.src = resident.previewUrl;

// Your timeout detects a wedged single realm; restart performs the recovery.
await sandbox.restart({
  preview: previewIframe,
  beforeStart: (fs) =>
    fs.writeFile('/project/src/wedge.js', "export const pluginState = 'repaired';\n"),
});
console.log(sandbox.capabilityReport);
```

`runBin` resolves to the program's exit code; its output, the report of an uncaught error included,
goes to `sandbox.runtime.on`. It rejects with an error the bin threw as it loaded.

If the bin ends before it listens on `port`, `startBin` rejects at once with
`SandboxResidentExitError`: `exitCode` is the process's, `stdout` and `stderr` are what it
printed, and the message ends with that stderr (a Node API rifty lacks that ended it: its
`NotImplementedError`, with the same output). A bin that lives on without the port rejects after
30 s, or `startBin({ …, startupTimeoutMs })`, with the same `stdout` and `stderr` and the ports it does listen on
(`next dev` needs 4–9 s on two to eight cores of a desktop, 11 s on one). The port may be opened by a process the bin
started (`next dev`). A start that fails once
the bin was launched closes the Worker; files a bin wrote before it ended are kept if storage takes
them within 10 s. Fix the files in
`sandbox.restart({ preview, beforeStart: (fs) => fs.writeFile(…) })`, then call `startBin` again. A
bin that never yields (`while (true) {}`) blocks that limit too: set your own timeout and
`restart`.

`startBin` resolves once the page has the files its preview loads late, or after 5 s of a request that
hangs. One that does not come rejects it, and a `restart()` that starts the bin again, with the browser's
error, and every preview answers 502 with it: load the page again, it keeps a failed `import()` until then.
The bin runs on; `stopResident()` ends it.

Every port a program of the sandbox opens is told, one of a process it started too, so a project
command has a preview as well:

```ts
sandbox.runtime.on((event) => {
  if (event.type !== 'ports') return;
  const web = event.ports.find(({ port }) => port === 3000);
  if (web) previewIframe.src = web.previewUrl;
});
project.run('npm run dev');
```

`ports` holds all that are open now, on each change, and each `previewUrl` is routed by then. It is empty after a
restart, `stopResident()`, `dispose()` or the program's end; on OPFS storage the flush's wait already holds only a
child process's (the program's ports go at its stop, ADR-0697; one it binds in the wait is told, and goes at its death;
beside a project command the stop ends none). Subscribe before the program starts: there is no
replay. Where `startBin` refuses for want of a preview, the event does not come (a service worker that answered later
than its 30 s and routes no previews is told in a `logger` warning); where
`toolchain.dev-hmr` is `degraded` (no Service Worker controls the page) it comes, and its URL does not load.
Edit its files meanwhile through `project.fs` or `sandbox.fs`: a dev server updates the page.

A program's page is a page of `http://localhost:<port>` for its server, whatever site you are (ADR-0702): a dev server
that checks `Host` or the `Origin` of a socket needs no setting.

A bin that ends later, by itself, takes its Worker with it, as a process its port and connections:

```ts
sandbox.runtime.on((event) => {
  if (event.type === 'exit' && event.reason === 'exited') showStopped(event.exitCode);
});
```

`exitCode` is Node's: 0 after `server.close()` with nothing left, 1 after an uncaught error (its report is on
`stderr`); a bin that kills itself by a signal has the shell's 128+n. A `runtime.eval()` beside the server is part of its
process: its `process.exit()` or a rejection nobody handles ends both. `error` has none: the Worker crashed. `restart()` starts the bin again, `stopResident()` gives an empty
Worker. Without either, calls fail as after a crash, and a `project.run()` that fails so leaves an empty Worker
to the next one: a bin that ended is started by `restart()` alone, and no more once another `startBin` ran. Files the bin wrote are kept on OPFS if storage takes
them within 10 s, else `stderr` tells. In memory storage its Worker hands them to the page as it ends, with every
other file it holds (as a retiring `runBin`), and `restart()` or `stopResident()` starts the next Worker over them
(`tests/no-coi/no-coi-resident-exit-files.spec.ts`). Where that fails (the files cannot be read or cloned, or fail the
page's check), `stderr` says `[rifty] the files it wrote are not kept: …`, the `exit` event comes all the
same, and the page keeps the files it had before. They go with the page.

In memory storage one rule gives what the next `stopResident()`, `restart()` or `dispose()` reports of a `startBin`:
`unflushedWrites` is `false` only if the Worker refused the start and went on, or the page took the bin's files as it
ended. Else it is `true`: the bin still launches or runs, its start ended the Worker (also the start `restart()`
makes), its Worker crashed, its files were not taken. `true` says that nobody vouches for its files, not that it had
any: the page cannot tell whether it wrote. With a port already taken the program may not even have begun, and the
report is `true` all the same. What it did write is lost. A retained `runBin`'s files also go with `restart()`,
reported `false` (backlog `no-coi-bin-memory-restart`).

Cache headers for the Worker's files, bundled or copied from the Workbench `dist/assets/`:
a name with a content hash → `Cache-Control: public, max-age=31536000, immutable`; a name
without one (the copied `no-coi-toolchain-worker.js`, `quickjs.wasm`, `amaro.wasm`, `node-crypto.wasm`, `http-parser.wasm`, `zlib.wasm`, `brotli.wasm`, `node-assert.js`, `node-comparisons.js`, `node-test.js`, `node-domain.js`, `node-glob.js`, `node-members.js`, `node-sockets.js`, `node-websocket.js`, `vm-engine.js`, `module-hooks.js`, `parcel-watcher.js`, `node-source-map.js`, `fs-cp.js`, `node-options.js`, `watch-mode.js`) → `no-cache`, or an
upgrade keeps the old file. Vite hashes every name, the entry's too. A host that revalidates
the hashed files as well makes each child process wait for one more round trip.

### The global names in the Worker

Once this Worker can run a program its global has none of the browser's names, as in Node: no `self`,
`postMessage`, `XMLHttpRequest` or `scheduler`. Every `runtime.eval` here waits for that, so it never sees
them. A Worker file of your own that imports rifty's entry takes what it needs in its own lines, before
any `await`:

```js
import '@riftydev/workbench/no-coi-toolchain-worker';
const { location, XMLHttpRequest } = self;
```

What your file puts on `globalThis` under a name of its own (`globalThis.hostCall = …`) the main program and
`runtime.eval` see; a child process does not. Assign it: a new name that `defineProperty` makes not enumerable
is hidden. A browser name your file assigned to is hidden too.
A sandbox without `toolchain` keeps the browser's names.

### Files read on first use

Twenty files are read by the first call that needs them, from beside the Worker's own:
`node-options.js` (8 KB gzipped, the first `node` with an option such as `-e`, or with `NODE_OPTIONS`, the first look into `process.allowedNodeEnvironmentFlags`, the first `util.parseEnv` or `process.loadEnvFile`), `watch-mode.js` (3.7 KB gzipped, `node --watch`), `zlib.wasm` (30 KB gzipped, the first compression), `brotli.wasm` (168 KB gzipped, the first Brotli call), `node-crypto.wasm` (0.7 MB gzipped, the first
`node:crypto` key, signature, cipher or password hash), `http-parser.wasm` (29 KB gzipped, the first `http.request` over a socket of its own agent, or `require('_http_common')`), `amaro.wasm` (1 MB gzipped, the first `.ts` file), `node-glob.js` (15 KB gzipped, the first `fs.glob` or
`path.matchesGlob`), `node-members.js` (30 KB gzipped, the first `require('cluster')`, or the first call of `fs.promises.open`, `util.parseArgs`, `perf_hooks.createHistogram`, `util.MIMEType`, `util.diff`, `util.getSystemErrorName`, `tls.checkServerIdentity` and other rare functions), `node-assert.js` (12 KB gzipped, the first `require('assert')`), `node-test.js` (49 KB gzipped, the first `node:test` or `node --test`), `node-comparisons.js` (6 KB gzipped, the first `assert.deepEqual` or `util.isDeepStrictEqual`), `node-domain.js` (4 KB gzipped, the first `require('domain')`), `node-sockets.js` (12 KB gzipped, the first `node:dgram`, `net.BlockList` or `net.SocketAddress`), `node-websocket.js` (22 KB gzipped, the first `new WebSocket` to a server of the project), `vm-engine.js` (11 KB gzipped, the first `node:vm` context or script), `module-hooks.js` (8 KB
gzipped, the first `module.registerHooks()`, `-r` preload, replaced loading member of `Module` or call of one, changed `module.paths`, `require.resolve` with options, file under a written `Module.wrapper`), `parcel-watcher.js` (3 KB gzipped, the first `require('@parcel/watcher')`), `node-source-map.js` (7.5 KB gzipped, the first stack under `--enable-source-maps`) and `fs-cp.js` (4 KB gzipped, the first `fs.cp`). Vite's and webpack's builds emit them there. Another bundler: copy
them from `@riftydev/runtime-js/dist`, or set `globalThis.__RIFTY_ASSETS_URL` in the
Worker to the absolute URL of the directory that has them (another origin: with CORS headers). The dev servers of Vite 5 and 7 (8 does) do not
serve them beside a pre-bundled Worker; name their directory in the Worker's file (the build is not
affected):

```js
import '@riftydev/workbench/no-coi-toolchain-worker';
import file from '@riftydev/runtime-js/zlib.wasm?url';
if (file.endsWith('/zlib.wasm')) // the dev server; a build hashes the names and finds them itself
  globalThis.__RIFTY_ASSETS_URL = new URL('.', new URL(file, location.href)).href;
```

With webpack, set `__webpack_public_path__` in a module of its own that the entry imports first: the files' URLs are built as
the bundle loads, before the entry's body.

Vite 5's dev server also needs `optimizeDeps: { esbuildOptions: { target: 'es2022' } }`.
Under a CSP, `connect-src` must allow the files. One that does not come fails the call that needs
it; the error names the file, its URL and what to do.
Previews also want `worker-src blob:`: by a small Worker the page hears its servers while a debugger pauses it. Without it
they work, and the console says so once: a `GET` answered in such a pause is asked again, other requests get a 502.

A sandbox opens with two directories, with or without COI: `/workspace`, where `runtime.eval`
starts, and `/tmp`, its `os.tmpdir()`. Saved ones stay as they are. A saved file in the place of one
stays too: opening says so on stderr, and programs lack that directory until you move the file and
make it.

`storage` defaults to preferred OPFS at the origin root. `namespace` selects one
literal native directory before preload; omission keeps existing origin-root
files. Empty, dot, slash, backslash and NUL components reject before effects.
`required` rejects unavailable OPFS; `preferred` exposes a memory fallback through
`sandbox.vfs.reason`; `ephemeral` selects memory. Unreadable saved preload always
rejects. Required persistence is not browser eviction protection or storage isolation.

On the same origin as Workbench, give the SDK toolchain sandbox and Workbench
distinct `storage.namespace` values. Omitting both selects the same origin root;
the exclusive replica writer rejects the second with `OpfsPreloadError`
(`writer is unavailable or already occupied`), even under `preferred` (ADR-0425).

`startupTimeoutMs` defaults to 10000; positive integer through 2147483647.
It covers Worker construction/import, native VFS hydration and runtime readiness,
including restart. Expiry or Worker close rejects startup and terminates the
Worker. Service-worker registration, guest execution and snapshot/install work
have separate lifetimes. Startup configuration is captured before effects;
restart retains it.

Ready means the Worker can open, write files, install and apply a snapshot. What runs
a Node program (module loader, Node's globals and builtins, the child's module) the
Worker fetches from its start, beside opening; ready does not wait for it. The first
`runBin`, `startBin`, `project.run` or `runtime.eval` does, and so does an `install`,
`open` or `applySnapshot` that starts before it lands; `fs` (the sandbox's or a project's)
does not. `startupTimeoutMs` still binds
it: what readiness left of it, counted from the opened sandbox. If it fails (offline, a 503) or
has not landed by then (nor the QuickJS engine, where selected), each program call fails with
`SandboxProgramLoadError` (`sandboxErrorKind`: `program-load`) naming the reason: `runBin` and
`startBin` reject, `project.run` settles as `failed` with it, `runtime.eval` resolves
`ok: false` with it. `fs`, `install`, `open` and `applySnapshot` need none of it and keep
working; the error names the recovery: `sandbox.restart()`.

The Worker fetches the installer and the project command's code when first used. A
file that fails to load stops the call before it writes, with the browser's reason:

- an installer file: `toolchain.install` rejects; `npm install` in a project command
  exits 1 with the reason on stderr. `open`, `runBin` and `startBin` read the saved
  lockfile through one of these files and can reject too.
- the project command's code: every `project.run` settles as `failed`.

Chromium keeps the failure for the life of the Worker, so retry after
`await sandbox.restart({ preview: { src: '' } })` (or your preview iframe). In memory
storage, the new Worker has what the host wrote and what the last install, open or
command left.

For CI-baked dependencies, use published `produceDependencySnapshot` from
`@riftydev/workbench`, serve its archive and apply explicitly:

```ts
await sandbox.toolchain.applySnapshot({
  cwd: '/project',
  snapshot: { assetUrl, snapshotId, templateId },
});
// Explicit replacement of conflicting payload targets:
await sandbox.toolchain.applySnapshot({
  cwd: '/project', snapshot: { assetUrl: updatedUrl, snapshotId: updatedId, templateId }, force: true,
});
```

The producer's `profile: 'frozen'` omits replay archives while retaining prepared
Vite/esbuild dependencies: use the installed tree as is. Apply, saved open and explicit
reapply use the same APIs; frozen neither writes nor purges the shared replay cache. Update
the Workbench producer/copied Worker before using v5. Frozen promises no offline reinstall: on a
cold shared cache with the lockfile kept, install fetches each substituted pin's tarball exactly as
the lockfile records it (integrity checked, no metadata, lockfile unchanged). When the registry
cannot serve it (here a 404), Vite 7.3.6's substituted `esbuild` makes `toolchain.install` reject with:

> EBROKENLOCK: package-lock.json installs esbuild@0.28.0 from its substitute esbuild-wasm@0.28.0 (shadow recipe rifty.shadow-substitution.esbuild.v2), but the tarball cache holds no intact copy of it. Downloading it from https://registry.npmjs.org/esbuild-wasm/-/esbuild-wasm-0.28.0.tgz failed (Failed to fetch tarball https://registry.npmjs.org/esbuild-wasm/-/esbuild-wasm-0.28.0.tgz: 404). The lockfile is unchanged: run install again once that URL serves the tarball. If it no longer will, delete package-lock.json and run install again: it re-resolves through the registry, and installed versions may change.

A project-command `npm install` prints the same text prefixed `npm: `. The exact-reinstall
route: ADR-0547 §Consequences.

No registry URL is needed. Every application validates the bounded input and
identities, including same-ID/forced calls. Default conflicts reject before
payload/cache writes; force replaces only payload targets, including descendants
of a directory replaced by a file. Other files survive. Success follows actual
persistence; failure rejects and may leave partial dependencies.

On a later page load, recreate the sandbox and call
`await sandbox.toolchain.open({ cwd: '/project' })` before using saved adapters.
Legacy `registryUrl` remains accepted but is unused. Open neither fetches an
artifact nor reinstalls, rewrites files or checks installation completion.
Missing/pending/old proof and missing/corrupt lock do not deny local source.
Only valid lock facts grant adapters; missing/corrupt dependencies or adapter
bytes fail at actual use. Explicit install/apply is optional recovery after
interruption, never an admission requirement or automatic retry.

Update SDK and copied Worker together (protocol v9). Older Workers reject during
handshake. Errors retain ordinary Error receipts; `sandboxErrorKind(error)` from
the SDK root discriminates known outcomes across Worker/package boundaries.
Unknown failures return undefined; preserve their original name/message/cause.

| Kind | Retry condition |
| --- | --- |
| busy | Active toolchain operation has settled; no automatic queue. |
| resident-busy | Stop the resident before the incompatible operation. |
| occupied | Native namespace holder closes; recreate sandbox. Both existing startup/guard deadlines retain native contention cause; guard expiry stays OpfsPreloadError. |
| snapshot-conflict | Host resolves conflicting payload targets or explicitly chooses force; same bytes and unrelated files are allowed. |
| snapshot-mismatch | Correct snapshot bytes/id/template/runtime compatibility before retry. |
| restart-busy | Active restart has settled. |
| registry-missing | Configure toolchain.registryUrl when creating the sandbox; a per-call host override does not connect shell installs. |
| persistence | Clear native storage fault and inspect effects/live data before recovery; a failed receipt can already have applied writes. |
| program-load | What runs a Node program did not load in this Worker; `sandbox.restart()` fetches it again. |

Unreadable OPFS preload rejects: clear the native fault and recreate the sandbox.
A permission/import timeout or hydration stall after admission is not occupied.

### Opening and application progress

```ts
import { createSandbox, sandboxErrorKind } from '@riftydev/sdk';
const opening = createSandbox({
  requireCrossOriginIsolation: false,
  toolchain: { workerUrl },
});
const unsubscribe = opening.runtime.on(event => {
  if (event.type === 'progress') console.log(event);
});
const sandbox = await opening; // Still waits for actual readiness.
// Subscription survives resolution and sandbox.restart().
// Later: unsubscribe(); await sandbox.dispose();
```

`SandboxOpening<T>` is a Promise with an early runtime.on view. No replay; attach
before await. Boot phases: worker-spawned → storage-admitted → toolchain-ready (what runs a
program loads after it: Headerless toolchain).
Native contention adds waiting-for-storage-writer with its cause before admission: another
owner's, or an old Worker's that let go of nothing before it was terminated (stuck, with a write or read under way, crashed, or replaced with no
flush asked).
Generic mode has no toolchain handshake phase.

Snapshot progress uses operation=snapshot and its existing request id (scoped to
one Worker generation; reset at replacement). Phases: fetch(bytes,total?),
entries(written,total), flush-cache(persisted,total), flush-payload(persisted,total).
Entries count changed payload files/directories, excluding root/cache; same bytes
write zero; a count arrives at each 1% of the total and once all are written. Flush
counts native pending watermark operations, not archive entries; one count per commit
(OPFS commits a batch of operations at once).
Missing, content-encoded or CORS-hidden-encoding byte totals stay absent. No pending native writes
means no flush-count event; failures never synthesize completion. These are separate
operation counts, not a percentage of the whole opening. Dispose/restart cancels
old requests; their late frames cannot update the replacement operation.

### One namespace across tabs

A `storage.namespace` has one owner per origin; it cannot be taken, only released by
its owner (ADR-0428). The replica writer guard is the lock; a waiting `createSandbox`
polls it, unordered. A tab asks the owner to release over a `BroadcastChannel`, the
owner answers busy or flushes and disposes, the asker opens. Host code, run as is by
`tests/no-coi/namespace-handover.spec.ts`:

<!-- namespace-holder recipe -->
```js
import { createSandbox, sandboxErrorKind } from '@riftydev/sdk';

export function namespaceHolder(options, { isBusy = () => false, onReleased = () => {}, answerMs = 1000 } = {}) {
  // Memory has no guard and keeps no files for the next tab.
  if (options.storage?.persistence !== 'required') throw new Error("namespaceHolder needs storage.persistence 'required'");
  const channel = new BroadcastChannel(`rifty-namespace:${options.storage.namespace}`);
  let sandbox = null; // set only while this tab owns the namespace
  let jobs = Promise.resolve(); // this tab's take() and release() calls, one at a time, each to its end
  function queue(job) {
    const run = jobs.then(job);
    jobs = run.catch(() => {});
    return run;
  }
  const release = () => queue(async () => {
    const owned = sandbox;
    if (owned === null) return 'free';
    if (isBusy()) return 'busy'; // the host's own turn
    sandbox = null; // nothing new starts on it
    try {
      await owned.fs.flush(); // refuses busy only while a resident starts
    } catch (error) {
      const kind = sandboxErrorKind(error);
      if (kind !== undefined) {
        sandbox = owned; // a refusal: this tab keeps it
        return kind;
      } // no kind: disposed, its Worker gone or replaced: nothing to keep
    }
    await owned.dispose(); // the taker opens once this Worker let the namespace go
    onReleased();
    return 'released';
  });
  channel.onmessage = async ({ data }) => {
    if (data.type === 'release' && sandbox !== null)
      channel.postMessage({ type: await release(), id: data.id });
  };
  // Resolves once the answer is known; the job ends when its opening settles.
  const take = () => new Promise((answered, failed) => queue(async () => {
    if (sandbox !== null) return answered({ answer: 'owned' });
    const answer = await ask();
    if (answer !== 'released' && answer !== 'no-answer') return answered({ answer });
    const opening = createSandbox(options); // waits for the guard
    const settled = opening.then((opened) => { sandbox = opened; }, () => {});
    answered({ answer, opening });
    await settled;
  }).catch(failed));
  function ask() {
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => done('no-answer'), answerMs);
      const done = (type) => {
        clearTimeout(timer);
        channel.removeEventListener('message', onAnswer);
        resolve(type);
      };
      const onAnswer = ({ data }) => data.id === id && data.type !== 'release' && done(data.type);
      channel.addEventListener('message', onAnswer);
      channel.postMessage({ type: 'release', id });
    });
  }
  return { take, release, get sandbox() { return sandbox; } };
}
```

`take()` answers `owned` (this tab already owns), `released` or `no-answer` (both with
an `opening`), or `busy` (or another `sandboxErrorKind`: the owner keeps it) without
opening anything; a refusal that arrives after `answerMs` comes too late, the tab has
already opened. `no-answer` = no tab answered in time: the namespace is free, or its
owner has no listener, is mid-release to another tab, has its own opening pending,
is still in synchronous guest code (below), or its page is hung (frozen: not
produced, see below). Its opening then gets the
namespace or rejects at `startupTimeoutMs` (or 30 s, the guard's own deadline, if
sooner), `occupied` when it was waiting for the guard. Two takers at once: the guard
admits one, the other waits the same way. A started opening cannot be cancelled;
meanwhile the tab can be admitted.
For a non-`blob:` `workerUrl`, `opening.runtime.on` attached after `take()` resolves
misses `worker-spawned` only.

`release()` answers `released`, `free` (nothing to release) or a refusal: `busy` from
`isBusy`, or the kind `flush()` rejected with; on a refusal this tab still owns.
One tab's `take()` and `release()` calls, the release a request asks for included, run
one at a time in call order, each to its end (a `take()` until its opening settles): a
`take()` after a `take()` that opened answers `owned`, a `release()` after a `take()`
releases what it opened, and a request that arrives while this tab's own opening is pending is
not answered (`no-answer` above).
A sandbox disposed past the holder, or whose Worker is gone (crashed; or replaced by
`runtime.reset()` or `restart()` while the flush is pending: mark those in `isBusy`), is
released on the next request or `release()`; until then `take()` answers `owned`: after
an `exit` with `reason: 'error'` or `'exited'`, call `release()`, then `take()`.
The Worker answers `flush()` only once synchronous guest code yields (a CPU-bound
`runtime.eval`, `runBin` or command). Until then `holder.sandbox` is null, so the host
has no handle to stop it; an asker whose `answerMs` passes opens on `no-answer` and
waits at the guard, `occupied` if the loop outlasts its deadline (above). The loop
finishes, then release; a loop that never yields holds the namespace, and this tab's
later calls, until its page goes. Mark such work in `isBusy`, which is read before `sandbox` goes null.

The host still owns: `isBusy`, for every turn it wants kept. `flush()` refuses `busy`
only while a resident starts; not during a project command (`project.run`, its
`npm install` included), `toolchain.install`, `runBin`, `runtime.eval` or a running
resident from `startBin`: release kills what awaits I/O or timers there (the taker
starts its own resident).
Also: starting a turn only on a non-null `holder.sandbox` (null during a release,
back if refused); `answerMs`; what to do on `busy`, `no-answer`, `occupied` and other
answers; ending ownership with `release()`; the UI of a tab that released
(`onReleased`); `isBusy` and `onReleased` that never throw (a throw rejects
`release()` and leaves a request unanswered). A write in flight at `dispose()` rejects `WorkerTerminated` with unknown
effects; `release()` flushes every write started before it.

Measured 2026-12-20, Chromium 148.0.7778.96 headless, macOS, Apple M3 Pro, 20 files
(spread, not a bound): flush of an idle owner < 1 ms; its `dispose()` → taker's
`storage-admitted` 7–25 ms, resolved 18–36 ms; owner with a resident, a command or a
write in flight, disposed: 46–76 ms, 108–147 ms; owner page closed, reloaded or
navigated without `dispose()`: 62–78 ms from the call, 134–163 ms. `createSandbox` →
`waiting-for-storage-writer` 73–80 ms. An abandoned opening released on resolution
frees the namespace 174–230 ms after the owner's `dispose()`. A frozen owner page was
not produced: `Page.setWebLifecycleState` left the page running. Measured before `dispose()`
waited for the owner's flush (above): two more Worker answers (probe, flush) for an idle owner;
with a resident or a write in flight, also its pending spaced batch (ADR-0643).

### Original npm and npx (provisional, no COI)

For a **new sandbox**, serve the matching Workbench `dist/assets/npm-11.21.3.bin`
unchanged on the page origin as `application/octet-stream`. The file is already
gzip-compressed. Omit HTTP `Content-Encoding` so the browser delivers those gzip bytes.
Use matching SDK and Worker assets.

```ts
const sandbox = await createSandbox({
  requireCrossOriginIsolation: false,
  serviceWorkerUrl: '/sw.js',
  storage: { namespace: 'new-app', persistence: 'required' },
  toolchain: {
    workerUrl: '/assets/no-coi-toolchain-worker.js',
    npmImageUrl: '/assets/npm-11.21.3.bin',
    registryUrl: '/npm-registry',
    registryOrigin, // public upstream origin served by the proxy
  },
})
await sandbox.fs.writeFile('/app/package.json', '{"name":"app","private":true}')
const app = sandbox.project({ root: '/app' })
const result = await app.run('npm install express').completion
```

The first project command in each Worker loads and verifies the image (~3 MB transfer,
12 MB decoded). Missing, corrupt or cancelled loads report an error without running
the command. The next command can try again. Omit `npmImageUrl` to keep the default
commands and fetch no image. The login environment sets `npm_config_registry` to
the upstream origin (or the registry URL without mapping). Without a registry the
login default is npm's offline mode. Loopback addresses belong to the guest.
For a proxy on localhost, set `registryOrigin` to the public upstream origin. Explicit `env` replaces the login environment,
including PATH. Normal npm configuration applies. These defaults do not restrict network access.

`/usr/local/bin/npm` and `npx` link to the unmodified CLI. npm's files and links are
read-only. Global installs share the sandbox's writable prefix. Lifecycle scripts run
with guest permissions. Child processes need the rifty Service Worker: by default it
controls the page at scope `/`. To keep it off the host's pages, pass
`serviceWorkerScope: '/rifty/'` and serve `toolchain.workerUrl` under `/rifty/`;
preview (`startBin`) then throws `NotImplementedError` unless that scope holds both
the page and `/preview/`.
The built-in client's native package substitutions do not apply.

Use separate storage for client installations and snapshots. Original npm mode
rejects `toolchain.install` (npm-client). Before mounting, the Worker refuses a
sandbox with any client install stamp because `npm ci` could partially erase a protected tree.

`npmImageMode: 'fallback'` in `toolchain` keeps the default client, its installs and its
substitutions, and lets the original npm answer only the commands the client does not have
(`npm ls`, `npm view`, `npm config`, `npm create` …). The first of them fetches the image, not
the first project command. Programs of the sandbox find the same `npm` on PATH, installs
included. `npm update`, `dedupe`, `prune`, `rebuild`, `link` and `audit fix` are refused by name
(ADR-0650).

### Registry connection for default shell installs

Set `toolchain.registryOrigin` beside `registryUrl` to route guest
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

Set `toolchain: { workerUrl, registryUrl }` when creating the sandbox to allow
project/agent `npm install [<pkg>…]`. The captured endpoint survives restart;
`toolchain.registryConnected` is a readonly configuration fact, not a probe.
The command uses the same installer/claims/activation as host toolchain.install.
Given packages, it makes a package.json that is not there; registry semver/tag specs and
`-D`/`--save-dev`, `-E`/`--save-exact`, `-S`/`--save`, `--prefer-online` are supported.
Manifest/lock dependency maps save resolved npm ranges; failed acquisition restores
our manifest edit. Concurrent edits remain intact and cannot certify an install.

Omitting the connection is valid: shell install fails before install writes/fetch
with `sandboxErrorKind(outcome.error) === 'registry-missing'`. Existing dependencies
remain usable. Per-call host `install({ registryUrl })` does not connect later shell
calls. Install shares command busy/Stop and project readonly policy; installs that programs
of one command start go one at a time. `npm install` and `npm ci` run install scripts as npm does;
`toolchain.install` refuses a package that has some, unless `ignore-scripts` of an `.npmrc` installs it without them, as npm. Unsupported specs and flags retain their
existing loud errors.

### Git over a CORS proxy

Pass a trusted smart-HTTP proxy in the command environment. It can see the
repository login. A command prefix overrides this value. Empty disables the proxy.

```ts
const result = await project.run('git clone https://github.com/owner/repo', {
  env: { RIFTY_GIT_CORS_PROXY: 'https://proxy.example' },
}).completion;
```

Clone saves the proxy address in `http.corsProxy` for later fetches.
If the proxy requires a login, supply it again on each call.

### Agent files and commands without COI

```ts
const project = sandbox.project({ root: '/project', readonlyPaths: ['locked'] });
await project.fs.mkdir('src', { recursive: true });
await project.fs.writeFile('src/input.txt', 'hello');
console.log(await project.fs.readdir('src'));
console.log(await project.fs.stat('src/input.txt'));
await project.fs.rename('src/input.txt', 'src/message.txt');

const run = project.run('npm run build', { cwd: '.', env: { NODE_ENV: 'production' } });
run.onOutput(({ stream, chunk }) => console.log(stream, chunk));
const result = await run.completion; // or await run.stop()
console.log(result.status, result.exitCode, result.effects, result.worker);
await project.fs.rm('src/message.txt');
```

`project` is immutable configuration. Each run gets fresh Shell cwd/env: the
given `env` exactly, or without one the login env (`HOME=/home/rifty`,
`USER=rifty`, `SHELL=/bin/sh`, `PATH=/usr/local/bin:/usr/bin:/bin`); cd
changes subsequent segments of that call. Files persist. Each `node` and
`runBin` gets fresh stdout and stderr and restores own `process` properties
on exit. Project commands get fresh stdin. In a retained Worker, `runBin`
keeps the host stream fed by `runtime.writeStdin`. Replacing `process.stdin`
lasts one invocation. Ending or destroying that stream affects later bins.

A property that cannot
be restored or a new or changed non-configurable global replaces the Worker
after a successful flush. So does a `runBin` that exits with its `listen()`
unsettled or a request open, to its own server or to one started by
`runtime.eval`, which ends with the Worker. A server that `runtime.eval` code
opens while a `runBin` runs counts as the bin's: the bin waits for it, and it
closes when the bin ends. A server opened before stays. For example, loading `graceful-fs` directly or via
ExcelJS installs a non-configurable queue. Subscribers to `sandbox.runtime.on`
see `exit` with reason `reset`, then `ready`, before `project.run` completes
with `worker: 'replaced'`. The exit code, output and flushed files stand.
Processes in one shell line still share the realm. If a flush fails or
`runBin` throws before flushing, the live Worker keeps unsaved files and
any locked changes until a command or `runBin` flushes successfully. The
existing retirement rules for lost process identity and Error stack slots
still apply (ADR-0601, ADR-0581).
Configurable globals, builtin patches, intrinsics and nested state can persist
across commands (compat process.md, "Shared realm across no-COI `node` invocations"). They
and their children see Node's global names only, not the browser's ("Global names" there). Relative file paths,
cwd and readonly paths resolve from root; absolute paths retain their VFS
meaning. Root is a path origin, not a filesystem jail. Optional allowedCommands
permits only exact names at Shell dispatch, including nested npm scripts.
Background jobs are rejected before launch. Policy covers ordinary Node and
installed-tool writes, not hostile JS. By default, `npm install` uses the connected
client registry described above. With `npmImageUrl`, npm and npx run from PATH.

Completion reports exited/cancelled/failed, captured stdout/stderr, exitCode
(null when unavailable), effects and Worker state. Output subscriptions do not
replay: attach immediately. Stop is Ctrl-C: a program without a SIGINT listener ends at
once with 130, its servers, children and timers with it, as in Node; one with a listener ends when
the listener ends it, with the status it exits with. The Worker is kept. It is replaced, and the new one has every file,
when the ended program left a request, a WebSocket or an import open, or when it has
not ended within one second. A Worker whose thread does not answer within that second (a
`while (true)` loop, a long synchronous step) is replaced at once: what the program wrote
since the last completed command is lost in memory storage and `effects` is unknown; what
the host wrote through `sandbox.fs` and `project.fs` stays. A file the program made goes
with it, also one the host has renamed: what the new name had before is back.
A never-admitted invocation (busy Worker, invalid input) reports `failed` even
after Stop. Failed or unknown persistence of a settled command is also reported
as `unflushedWrites` by the next `restart`.
Recovery never replays a command or promises rollback. Memory recovery uses the
retained image; unknown effects can be lost. Concurrent finite operations reject
busy. `sandbox.fs`, `runtime.writeFile` and `project.fs` go on beside a command: its
`readonlyPaths` and `effects.applied` are not theirs (`persistence` is of the storage, so a
host's write it did not take fails the command too), `project.fs` keeps to its own project's,
and what the program has `require`d stays as loaded. A `runtime.eval` there is refused.
Project methods alongside a resident bin reject resident-concurrency.

To return from preview to project commands, call `await sandbox.stopResident()`.
It replaces the Worker using the same recovery owner as restart, clears resident
replay and returns `{unflushedWrites, resident: null}`; on OPFS storage it first waits
for the old Worker's files as `restart()` does (below). The host clears its iframe.
It is an explicit realm replacement even without a current resident; acknowledged
files follow existing recovery guarantees. Ordinary `restart({preview})` still
relaunches the resident. Both reject overlapping replacement.

On OPFS storage, `restart()` and `stopResident()` first wait for the files the old
Worker holds to reach disk, writes no flush covered yet included (`runtime.writeFile`, a
running resident bin's, one whose `fsync` returned), and only then replace the Worker.
Two bounds, both counted from the call: the Worker must answer within 1 s (one stuck in synchronous
code, `while (true) {}`, or still loading its program for a waiting `eval`, is replaced then), and its
files get at most 30 s in total. `unflushedWrites` is `true` when either bound runs out, the program is
still at its calls 1 s after its stop (below), storage reports a failed write, a project command runs at
the call (also one that ends cleanly meanwhile, everything on disk: what runs beside it is not stopped,
backlog `restart-loses-writes-after-flush-answer`), a `startBin` launch owns the Worker, or the Worker
crashed or ended with its bin (`exit` with `reason: 'error'` or `'exited'`, also when called from that
listener): neither waits for the last two, both replace it at once (a project command whose program
holds the Worker's thread, a synchronous loop, answers nothing: the 1 s bound). Memory storage
(`ephemeral`, or the `preferred` fallback) has nothing to wait for: both replace the Worker at once, as
before, and what a `startBin` leaves `unflushedWrites` at is the one rule above. A `sandbox.fs` write or `runtime.writeFile` sent before the call lands within the bounds, unless
refused as busy when it arrived (then it never applied); past them `unflushedWrites` is `true` (a
pending `sandbox.fs` call rejects with `WorkerTerminated`). Code still running at the call (an `eval`
awaiting a timer, `runBin`, `toolchain.install`/`open`/`applySnapshot`, a resident bin, the one
`stopResident()` ends included) holds the Worker only for the calls it has made that count. What counts:
an fs call, a read or a write, an async `zlib` call and a call to `@parcel/watcher`, not answered yet; a
read of stdin that waits and a transferred stream's open port do not. Once its Worker takes the stop (at
once if idle; after fs calls sent before it; within the 1 s liveness bound) what it had open then
closes: it stops serving other realms of the origin on those ports and frees them, ends its open
connections (a request it accepted, its own upload); it prints nothing more; before the flush it ends in
place, as a process killed by a signal, once a check (a host timer) finds no such call of its own
unanswered (a write in progress lands, and so does a chain of them it began: a stream, a pipeline,
writes in a row; meanwhile it runs on, as on main for the whole flush, for up to 1 s: its timers fire,
its requests go out, a port it opens itself lives till its death and is served and told in `ports`
(backlog `flush-wait-serves-sibling-realms`), a child it spawns starts (one that asks the fs waits
unanswered), its own exit or throw ends it as Node's, `'exit'` listeners run; a `runBin` that ends in
the wait rejects `WorkerTerminated` all the same, its writes saved). The program is given up to 1 s,
from when its Worker takes the stop, to finish what it began; one with such a call still in flight then
is ended where it stands: what it had written is saved, the rest is not, and `unflushedWrites` is `true`
(also where it wrote nothing: a write may follow). `toolchain.install`, `open` and `applySnapshot` are
not waited for as a chain: they end at the first check, what they wrote is saved, the call rejects, and
`unflushedWrites` stays `false`. No event tells of the wait but `ports`. From then on it writes nothing
(a later call does not return), binds and sends nothing; its child processes hear its end as a killed
parent's (their input ends, one IPC `disconnect`); a call still pending rejects with `WorkerTerminated`,
never with a result its end made. Its child processes are not ended until the Worker is: during the wait
a child runs on, its server answers other realms and holds its port (backlog
`flush-wait-serves-sibling-realms`); a child's write past the stop gets no answer and lands nothing.
With the flush's answer the Worker ends itself and frees the storage for the next one, or, with a write
or a read under way, is terminated.

`await sandbox.dispose()` resolves `{unflushedWrites}` (before: `void`). Within the call, as
before: every method refuses, a call in flight rejects `WorkerTerminated` ("Worker was disposed",
unknown effects; one still awaiting the Worker's readiness: "Runtime is not running",
`RUNTIME_NOT_RUNNING`; a running project command settles `failed`, `worker: 'terminated'`, once
the Worker is let go, `cancelled` if `run.stop()` was called on it; a
`restart()`/`stopResident()` in progress rejects "Sandbox was disposed during restart", with
`WorkerTerminated` while it awaits an answer of its replacement Worker (handshake, restore,
relaunch), or with a rejecting `beforeStart` callback's own error),
preview and events stop, and the page sends the Worker nothing new. Then, on OPFS storage, the
Worker is let go only once its files are on disk, with the bounds, exceptions and window of
`restart()` above; `unflushedWrites` follows its rules (a `sandbox.fs` or `project.fs` write in flight at the
call, or a `beforeStart` fs kept and called past it, counts, though nothing may be lost). The
program ends before the flush, as in `restart()`: its ports are free within the wait, a child
process's server still answers until the promise settles. Await `dispose()` before reusing the
namespace. Memory
storage and generic mode let the Worker go within the call; generic mode counts no writes and
resolves `{unflushedWrites: false}` (a `sandbox.fs` call in flight still rejects `WorkerTerminated`
with unknown effects). `sandbox.runtime.dispose()` is the
same call, typed `void`. Before opening the same namespace again, here or in another tab, await
it: unawaited, the opening waits at the writer guard, and a flush that outlasts its
`startupTimeoutMs` rejects it, retryable once disposed (nothing is lost or torn): `occupied`
(`ERR_STORAGE_OCCUPIED`) when it was waiting at the guard, the handshake timeout
(`NotImplementedError`, "did not complete … handshake") when that deadline passed while its
Worker still imported.

Raw sandbox.fs also provides readdir/stat/mkdir/rename/rm/flush; relative paths
remain VFS-rooted. Stat/dirent results are plain VFS metadata records. New
mutations/flush return applied/persistence receipts (memory/flushed); writeFile
preserves its void result. Failed operations carry error.effects for application
and persistence uncertainty. Console runtime.eval prints expression values and
resolves success with value undefined; file/command methods supply structured
results. Eval success never certifies persistence: `sandbox.fs.flush()` receipts
and the next `restart().unflushedWrites` are the durability report. On OPFS
storage commits are spaced 100 ms apart (ADR-0643): a write no barrier covered
(a running resident bin's, `runtime.writeFile`'s) that follows the last
admission by less than 100 ms is admitted into a commit when 100 ms have passed
since that admission, on the Worker's timer (a busy event loop or a throttled or
frozen background tab delays it), or
when the commit then running lands if that is later, and is on OPFS when its
own commit lands. `restart()`, `stopResident()` and `dispose()` wait for it within their bounds
(above); a closed page before that loses it without a report, reopening at the last committed state. A guest `fsync` is no barrier on
OPFS storage (ADR-0682): it answers at once (`fsyncSync` too), and the writes
before it go in the next spaced batch, one batch interval after the previous
admission plus the commits it queues behind (after a failed save it waits for
the drain before it, `EIO` if that save was of its file, a directory above it
or `/`; `fsyncSync`, which cannot wait, answers in the call, `EIO` for the same
files, so it neither holds the program nor sees a healing rewrite until its
batch lands; writes lost after a sync request covered them go again with each
next batch, after `k` refused commits in a row min(100 ms · 2^`k`, 3.2 s)
apart, those no request covered may not) —
a write it covered is lost the same way, in order, never torn (a child's write
over 256 KiB crosses in pieces and may land in part).

Every `sandbox.fs` and `project.fs` method takes an optional `signal`
(`readFile(path, { signal })`, `readFile(path, { encoding: 'utf8', signal })`,
`writeFile(path, data, { signal })`, `rm(path, { recursive, signal })`,
`flush({ signal })`, …). Abort means the caller stops waiting: the call rejects
Node's `AbortError` (`code: 'ABORT_ERR'`, `cause` = the signal's reason) at once,
or without sending anything if the signal is aborted before the operation is
sent (`sandbox.fs` sends within the call; `project.fs` after its toolchain
wait, so an abort in the same tick sends nothing). Abort does not stop a sent operation: the Worker completes it,
so an aborted mutation may still be applied and persisted. Read the state back or `flush()` when you need to know.
The Worker stays busy until that operation really ends, so right after an abort
any `project.fs` or `project.run` call and any `sandbox.toolchain` call
(`install`, `open`, `applySnapshot`, `runBin`, `startBin`) may reject
`SandboxToolchainBusyError`; retry it. Its late outcome still counts toward the
next `restart().unflushedWrites`. If an earlier `abort` listener on the same signal
calls `stopImmediatePropagation()`, the call rejects `AbortError` only once the
operation ends, never with its result.

```ts
const turn = new AbortController();
const listing = project.fs.readdir('src', { signal: turn.signal });
turn.abort(); // listing rejects AbortError now; the Worker is not terminated
```

This mode owns runtime, VFS, npm install, installed registry-twin admission, and bin
execution in one Worker. `startBin` is package-generic; the requested port
resolves only after listen and routes through the existing SW HTTP/WebSocket
preview bridge. `restart` is explicit because an alive CPU-wedged Worker cannot
self-report; it visibly reloads the supplied iframe and reports whether a
write may not have reached disk (`unflushedWrites`, above). Threaded WASM still throws by
named feature.

Generic mode takes `maxCpus`: guest programs see `min(host logical cores, maxCpus)` CPUs
(`os.availableParallelism()`, `os.cpus().length`, `navigator.hardwareConcurrency`), default 4.
It caps, never inflates; any positive integer, anything else rejects before any effect.
Toolchain mode refuses it: its realms report 1 CPU (no `worker_threads` there), and a project
command's `navigator.hardwareConcurrency` stays the browser's. See ADR-0629.

`createSandbox` degrades gracefully: OPFS init failure falls back to in-memory
storage (`sandbox.vfs.reason`), and service-worker registration failure only
disables the preview path and child processes (`sandbox.swError`) — the REPL keeps working. A server or
proxy that takes the request for `/sw.js` and never answers ends the wait too: after 5 s an active service
worker of the same script serves on, if it speaks this version's protocol; without one the sandbox opens
after 30 s, with the reason in `swError`, in a warning and in `capabilityReport`. If the answer comes after
all, that service worker takes the page: previews load then, child processes start after a `restart()`. Pass
`skipServiceWorker: true` for headless eval-only use, or
`requireCrossOriginIsolation: false` to inspect capabilities without throwing.

> **One sandbox per realm (v0.1).** Generic mode's page VFS and the service
> worker are realm-global. Toolchain mode owns VFS/runtime inside its one Worker;
> service-worker registration remains page-global. Register
> `sandbox.runtime.on(...)` right after boot so you don't miss early events.

## Subpaths — reach any layer directly

Each subpath re-exports the matching scoped package, so you never need a second
`npm i`:

| Subpath | Re-exports | Subpath | Re-exports |
|---|---|---|---|
| `@riftydev/sdk/vfs` | `@riftydev/vfs` | `@riftydev/sdk/net` | `@riftydev/net` |
| `@riftydev/sdk/io` | `@riftydev/io` | `@riftydev/sdk/npm-client` | `@riftydev/npm-client` |
| `@riftydev/sdk/kernel` | `@riftydev/kernel` | `@riftydev/sdk/shell` | `@riftydev/shell` |
| `@riftydev/sdk/runtime` | `@riftydev/runtime-js` | `@riftydev/sdk/terminal` | `@riftydev/terminal` |
| `@riftydev/sdk/wasi` | `@riftydev/runtime-wasi` | `@riftydev/sdk/service-worker` | `@riftydev/service-worker` |

```ts
import { MemoryVfs } from '@riftydev/sdk/vfs';
import { runWasi } from '@riftydev/sdk/wasi';
```

The scoped packages stay separate dependencies (never inlined), so importing a
layer via `@riftydev/sdk/...` and via `@riftydev/...` resolves to the **same**
singleton state — safe to mix.

## License

MIT

### No-COI VM selection

`node:vm` runs on the page's own engine (`host`) by default, with no QuickJS WASM preload.
This is degraded: contexts share the host's built-in classes, so `instanceof` is true across contexts and a
patched prototype is seen by all. The capability report discloses it.
Pass top-level `vmEngine: 'quickjs'` to `createSandbox` for the existing real-realm
engine; it loads WASM before the first program, not before ready (ADR-0620), and
retains selection on restart. A failed load fails the `vm` call that needs it;
`sandbox.restart()` loads it again.
The generic runtime has the same default (ADR-0674).

### Capability report on a no-COI composition

The owner's ready message carries its composition (`capabilities`, ADR-0622); `capabilityReport`
follows it (while a restart opens the next Worker, the last opened one's list). Stock lists all 14 capabilities: its report is unchanged. Each absent capability makes a
row `throwing`, its `error` the call's (`name`, `feature`: the call's, or for a module what each of
its members' starts with) plus `capability`, the one that error names:

| Capability absent | Row | `error.feature` | Call it matches |
|---|---|---|---|
| `child-process` | `child_process.spawn`, `child_process.spawn.stdio` | `child_process.spawn` | `spawn()` |
| `child-process` | `child_process.execSync` (stock refuses it too, no `capability`) | `child_process.execSync` | `execSync()` |
| `worker-threads` | `worker_threads.Worker`, `toolchain.threaded-wasm` (stock refuses them too, no `capability`) | `worker_threads.Worker` | `new Worker()` |
| `worker-threads` | `node:worker_threads` (new) | `worker_threads` | `new MessageChannel()` |
| `npm-install` | `npm.install` | `sandbox.toolchain.install` | `toolchain.install()` |
| `net` | `toolchain.dev-hmr` | `sandbox.toolchain.startBin` | `toolchain.startBin()` |
| `net` | `node:net` (new) | `net` | `net.createServer()` |
| `vm` | `node:vm` (whatever `vmEngine`) | `vm` | `vm.runInNewContext()` |
| `fetch` | `fetch` (new) | `fetch` | `fetch()` |
| `readline` | `node:readline` (new) | `readline` | `readline.createInterface()` |
| `web-streams` | `node:stream/web` (new) | `stream/web` | `new ReadableStream()` |
| `wasi` | `node:wasi` (new) | `wasi` | `new WASI()` |
| `zlib` | `node:zlib` (new) | `zlib` | `zlib.gzipSync()` |
| `shell` | `project.run` (new) | `sandbox.project.run` | `project().run()`: its outcome's `error`, the feature in its text |
| `shell` | `sh` (new; `child_process.spawn` of a file stays `working`) | `sh` | `spawn('sh')`, `exec()` |
| `shell` | `child_process.execSync` (as above; its command line is sh's) | `sh` | `execSync()` |
| `git` | `git` (new; names `shell`: `git` is a command of sh) | `child_process.spawn.shell-command` | `spawn('git')` |
| `native-twins` | `npm.native-twins` (new) | `twin-catalogue` | a package that needs a twin |
| `opfs` | `storage.opfs` (new) | `StorageCapabilityError` (no feature) | `storage: { persistence: 'required' }` |

Without `child-process` too, the `sh` and `git` rows are `spawn()`'s: `child_process.spawn`, naming `child-process`.

A Worker file of another protocol version than the page (an older one: no list) is refused at
the handshake, `NotImplementedError('sandbox.toolchain.worker')`: the list is never assumed.
