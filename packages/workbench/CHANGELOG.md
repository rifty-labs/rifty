# Changelog

- A `node-server` project whose program opens a second, lower port keeps the preview on its own port.
  Before, the second port took the preview; opened together with the project's, it also kept `run().ready`
  from settling.
- The assets hold `http-parser.wasm` (25 KB gzipped), read by the first `http.request` over a socket of the program's own or `require('_http_common')`: copy it with the others (ADR-0705).
- Without cross-origin isolation `tsx`, `node --import tsx`, `tsx watch`, `mocha --import=tsx` and `esbuild-register` run when the built-in npm installed them: esbuild's `transformSync`, `formatMessagesSync` and `analyzeMetafileSync` answer there as upstream's own process does; they were `NotImplementedError('worker_threads.Worker')`. The substitution catalog changes with it: `npm install` writes the trace of an earlier rifty's `package-lock.json` anew, versions kept; a dependency snapshot an earlier rifty made is refused by name: make it again.
- Without cross-origin isolation the main program's global object has Node's names only, as its child processes' has: no `self`, `scheduler`, `XMLHttpRequest`, `postMessage` (ADR-0703). jest 30 runs its default environment there. The embedder's own Worker file takes what it needs in its own lines, and what it puts on the global under a name of its own the main program sees.
- Without cross-origin isolation the Worker is no longer replaced after a program that used `AsyncLocalStorage` or `domain`: such a command and the next one start faster. Its context ends with it.
- Hapi, Node-RED, log4js, koa-session, `expo export` and `storybook build` run in the terminal: the members of `node:*` they read are there.
- New asset `node-members.js` beside the worker chunks: serve it with them, as `node-domain.js`. The first call of a rare member of `util`, `dns`, `tls`, `cluster` or `process` reads it; without it only that call fails, by name.
- One more file read on first use, `parcel-watcher.js` (3 KB gzipped): the first `require` of `@parcel/watcher` in a program reads it. Where your bundler does not emit such files, copy it with the others (README "Files read on first use").
- `chmod -R u+w .` works in a project with installed packages, and `fs.chmod` of the project, `package.json` or `node_modules` no longer makes rifty forget that they are installed (was: `EPERM` on `node_modules/.rifty-install-stamp.json`, nothing changed).
- The Playground presets that open from a baked snapshot have `package-lock.json` in npm's own layout: `npm install` with nothing to change leaves the file, and `git status`, as they were. A snapshot opened in the other runtime tier had its lock on one line.
- `produceDependencySnapshot` works again for projects with a package that has an install script (`core-js`; 0.14.0 refused them with `npm-client.lifecycle.install`), and now for a project with install scripts of its own (`prepare`). The scripts do not run, as with `npm ci --ignore-scripts`.
- dd-trace starts with a program in the terminal and finds a request's client among its proxies.
- New asset `node-sockets.js` beside the worker chunks: serve it with them, as `node-glob.js`. The first `net.BlockList` or `net.SocketAddress` reads it; without it only that call fails, by name.
- New asset `node-comparisons.js` (6 KB gzipped) beside the worker chunks: serve it with them. A program's first `assert.deepEqual` or `util.isDeepStrictEqual` reads it; without it only that call fails, by name.
- A no-COI project command or `runBin` whose program throws in a callback (a timer, a stream, `zlib.gzip`) ends with Node's report on stderr and status 1; the project's files and the next command are unharmed. Was `failed` with `WORKER_CRASHED`, no stderr and no status. `node -e` and a program on stdin likewise. An error of the entry itself still rejects `runBin`; its report is now on stderr too.
- A callback's error while the program waits at a top-level `await` ends a no-COI run too.
- A program's `error` and `unhandledrejection` listeners on `globalThis` (and `onerror`, `onunhandledrejection`) end with it on a page without COI: the next command's report was lost.
- No COI: in `node a.js && node b.js` a `MessagePort` that still held `a.js` at its `process.exit()` is closed with it, and `b.js` runs. Before, it was refused (`no-coi.nodeAfterLiveExit`).
- The no-COI toolchain Worker tells the page the ports its programs have open, as `toolchain-ports` (ADR-0706).
- The no-COI toolchain Worker answers the page's file calls while a project command runs (ADR-0418).
- The list of previews names a port as the turn of the program that opened it ends. A port tried and closed at once (`react-router-serve`, `get-port`, `detect-port` look for a free one so) is not in it: a frame opened on it got `503 No client to serve preview port <port>` (#1831).
- In a cross-origin isolated Workbench with the npm image, `npx --yes tsx src/a.ts` and `npx --yes tsx -e '…'` now finish. The esbuild Worker can load its own library from the mounted esbuild-wasm package.
- `checkSandboxSupport` releases the nested probe with its parent, avoiding a Chromium Worker leak when the child replies last.
- A shell started by the terminal can catch SIGINT sent to its PID.
- A no-COI project command runs its EXIT action before it completes: the action's output, files and status are the command's.
- A link with `download` in the preview saves the program's file. It saved the host page's HTML under that name (ADR-0690).
- New asset `fs-cp.js` (4 KB gzipped) beside the worker chunks: serve it with them, as `zlib.wasm` and `brotli.wasm`, which now carry their JS. A program's first `fs.cp` reads it; without it only that call fails, by name.
- The no-COI installer follows directory links before `..` in `mkdir` and `writeFile`. Nested commands such as `nodemon --exec ts-node` run the installed Node program as main.
- Breaking change. A dependency snapshot made by an earlier rifty is refused; produce it again. A project saved by one keeps its files: if it began with an install, its packages are installed again when it opens; if it began with a snapshot, it opens as it was, and `npm install` makes the command links.
- `fs.link`, `fs.linkSync`, `fs.promises.link` whose two names are on different guest mounts (the project, `/tmp`, `/home/rifty`, `/usr/local`, a twin) answer `EXDEV: cross-device link not permitted`, as Linux across two filesystems; on one mount, and for a new name on a twin (Linux `EROFS`, `backlog/runtime-js/fs-link-onto-read-only-mount-erofs`), `EPERM` as before. pnpm, whose store is in `/home/rifty`, then copies after two failed links per importing worker (pnpm 11.5.2), as Node with its store on another device (was: one failed link per file).
- Without cross-origin isolation, `process.stdin` of a Node command gives a redirected file in chunks of up to 64 KiB; `fs.read(0)` reads as much as it asks. After a handled throw from a stdin data listener, the program's own redirected file waits for another read while a pipe keeps flowing. A child that inherits the file still gets it copied ahead and reads on.
- The owner counts the writes of its store, with and without cross-origin isolation, so watchers of an idle project rest (ADR-0701).
- Without cross-origin isolation a program has Node's `SharedArrayBuffer`, for the memory of its own thread: vitest with jsdom 31 runs there. Threads stay refused by name (ADR-0694).
- A redirect with an absolute localhost address (`Location: http://localhost:3000/login`: Next's `NextResponse.redirect`, sign-in flows) works in the preview, also to another port the project listens on. The page was sent to the user's own machine.
- New asset `node-assert.js` (12 KB gzipped) beside the worker chunks: serve it with them, as `zlib.wasm`. A program's first `node:assert` reads it, Vite 5 and 7 at every start: without the file they do not run.
- `npm install` and `npm uninstall` without `package-lock.json` keep the installed versions and their addresses, as npm: rifty's own mark in `node_modules` no longer makes npm's record of the tree look out of date.
- The no-COI start set is smaller: the CommonJS lexer is JS (ADR-0687).
- Set `packageAcquisition.installOnRun: true` in registry mode to stream a new project's first `npm install` through the run terminal. Saved projects keep their usual restore behavior.
- no-COI `startBin` waits for its port in every process of the program, and names all the ports it has when it refuses (ADR-0693).
- A page in the preview sees the address it has on localhost, not `/preview/<port>/…`, so client-side routers find their routes. **Breaking:** if your page reads the preview frame's address (`frame.contentWindow.location`), it no longer finds `/preview/<port>/` there: it gets the program's own path. Do not compare it with the preview URL and do not take the port from it: keep the URL rifty gave you. Setting `frame.src` to that URL works as before. Serve the `sw.js` of the same release (ADR-0690).
- `project.run().ready` no longer rejects now and then with `Preview readiness routed proof failed with HTTP 502` while the dev server starts. Vite 8 opens and closes its port before it serves on it; a request that met the closed port counted as a failed start. A 502 of the preview's bridge is now asked again every 100 ms and rejects at `previewProbeTimeoutMs`, with the bridge's words in the error; a program that drops each connection sees these requests until then.
- **Security:** `@scope:registry=` and `registry=` of `.npmrc` were ignored without a word, and the package of that name came from the common registry. If a project of yours has them, look at what `package-lock.json` says under `resolved`: an installed package stays until it is installed again.
- `npm install` and `npm ci` take packages from the registries of `.npmrc` (the project's and `~/.npmrc`), `npm_config_*`, `--registry` and `--@scope:registry`. The page asks such a registry itself: it has to allow the page, and the `authorization` header, to read it (CORS). Its key goes with the request (`//host/:_authToken`, `_auth`, `username` with `_password`, `user:pass@`), to its own host alone; before Chromium 119 the browser takes it along where that registry redirects. What the registry proxy serves, npmjs.org too, goes through it without a key: private packages of it are not found. The error says that the key was not sent; without an optional one the install goes on and `npm warn` says it, unless the command names it (ADR-0685).
- Opening a project reads the same settings as `npm install` in its terminal, prints npm's warnings about them and refuses what npm refuses. Eddy is not asked for a project whose lock, or `node_modules` without one, has packages of another registry. `workspaces` in its `package.json` are refused there by name too.
- npm's flags are read as npm reads them: shortened (`--regi`), combined (`-sD`), after `--`, `--prefix` anywhere, also for `npm run`. A flag npm does not know gets npm's warning; it was refused.
- `ps` and `pgrep` show a running npm as npm titles its process: without flags, so without a key.
- `npm config get registry` and some more settings work without the npm image: Next 16 asks for it before it downloads its compiler.
- npm's settings are read by npm's own code (`@npmcli/config` 11.21.3): `~/.npmrc` and the global `npmrc` count for `ignore-scripts`, `loglevel` and the peer settings too, a wrong value gets npm's warning, and scripts are told of every setting that is not the default.
- `ProjectTerminal.snapshot().env` has `OLDPWD` after a `cd`, as bash exports it: in a project opened with that state (`initialTerminalState`) `cd -` goes back.
- Brotli in `node:zlib` works as in Node 24.16: `brotliCompress`, `brotliDecompress`, their `Sync` forms, `createBrotliCompress`, `createBrotliDecompress`, parameters, dictionaries, flushes and errors, with Node's bytes. Express with `compression` answers a browser in `br` where it answered 500, `got` and `axios` read a `br` answer, `vite-plugin-compression2` writes its `.br` files. It threw `NotImplementedError`. New asset `brotli.wasm` (168 KB gzipped) beside the worker chunks: serve it with them, as `zlib.wasm`; a program's first Brotli call reads it, and without it only that call fails, by name.
- no-COI: a resident program's event loop is watched for its whole life; its end saves what it wrote and closes its Worker (ADR-0691).
- A node server's entry path may hold `?`, `#` or `%`: it names a file, not a URL (ADR-0686).
- The preview is a client of the project's servers like another process (ADR-0688): it streams answers, waits for a server that is busy, and an ended process ends its answers. The table of ports is made by the page.
- The no-COI start set is smaller: the WebSocket bridge's page script is minified.
- The installer's async filesystem can create and read symbolic links through the Workbench's existing write guards.
- Every `SyncMirrorVfs` call resolves `..` after a linked directory as Node does. Removing or writing `linked/../name` no longer touches the same name beside the link. An empty path or `.` is refused as relative. The no-COI installer's own `writeFile` and `mkdir` still resolve it by name.
- The stock no-COI child entry (`no-coi-child-entry.ts`) is its composition handed to the child starter (`installNoCoiChildWorker`, ADR-0622); a set's child module calls the same starter with its own list. Same requests and files per stage.
- npm starts faster: its image carries the loader's analysis of npm's files, so the COI Workbench's guest Workers and the no-COI owner realm skip detection, CJS analysis and the body check over them (~270 ms per npm process measured; ADR-0684). The image grows by ~131 KB gzip.
- The no-COI owner core no longer imports `glue/npm-shell-command.ts` itself: the warning for an install whose script changed `package.json` takes `installNotKeptReason` through the installer module the core has loaded for that install (`no-coi-toolchain-install.ts`'s `notKeptReport`: stock's same `import()`, at the same moment). A no-COI owner composed without the npm installer and without the project command emits none of the installer's code by the frontend-build set's table (npm-client's installer and arborist, twin delivery, net's registry route: 376 KB min, 12 files fewer, from sources); the project command still emits it through its own imports. Stock requests and files per stage unchanged.
- SDK (no-COI) host: a recursive `fs.rm`/`fs.promises.rm`/`fs.rmdir`/`fs.promises.rmdir` of a tree holding an install claim (`node_modules/.rifty-install-stamp.json`) removes the whole tree, claim included, as `fs.rmSync` on this host and Node do. Before, it failed with `EPERM, unlink '…/.rifty-install-stamp.json'` and left the stamp and the entries after it.
- The kernel, no-COI owner and no-COI child worker entries list the web streams group, so their builtins are unchanged.
- A host that serves `dist/` file by file: `dist/kernel-worker.js`'s closure goes 116 → 119 files (+5.3 KB): io's `internal/web-streams.js` (219,643 B, out of io's shared chunk), runtime-js's group chunk with web stream transfer (6,833 B) and `internal/builtins/web-streams.js` (379 B); `typescript-worker.js` 91 → 93 (+4.8 KB). `owner-worker.js` and `dev-server-worker.js` keep their files and take ~222 KB less. Bundled `dist/assets` keep their files per realm and stage.
- `node --enable-source-maps dist/main` prints the TypeScript lines in the terminal, and so do tsx and mocha with `--import=tsx`. New asset `node-source-map.js` beside the worker chunks (7.5 KB gzipped): serve it with them, as `zlib.wasm`; the first stack that has a source map reads it.
- Persisted projects: a guest `fsync` (SQLite's sync included, e.g. pnpm's store index) no longer waits for an OPFS commit; it joins the next 100 ms batch (after a failed save it waits for the drain before it, as before). A tab killed before it lands reopens at an earlier state in order, never torn (ADR-0682; a child's write over 256 KiB crosses in pieces and may land in part).
- Programs that need `node:domain` run in the terminal: gulp 5, hapi 16, raven 2.
- New asset `node-domain.js` beside the worker chunks: serve it with them, as `node-glob.js`. The first `require('domain')` reads it; without it only that call fails, by name.
- The no-COI owner composition's `twins` part (ADR-0622; capability `native-twins`, provisional): the stock owner hands twin preparation, loaded where it was, unchanged; the stock child is unchanged. A composition may hand its absence, which throws `NotImplementedError` naming 'native-twins' where a native package (esbuild, rollup, lightningcss) would need a browser twin; a stock child's `twin.prepare` to such an owner is refused the same way.
- Programs of the terminal and of npm scripts know what their stdout and stderr are: `fs.fstat(1)`/`(2)` answer as in Node, and `sharp` (so `next/image`) works.
- New asset `module-hooks.js` (6 KB gzipped) beside the worker chunks: serve it with them, as `zlib.wasm`. A program's first `module.registerHooks()` reads it; without it only that call fails, by name.
- **Breaking:** programs, their children and Workers, and the dev server see Node's global names only: no `self`, `postMessage`, `XMLHttpRequest`. In the no-COI toolchain Worker only children do: the Worker is yours, its global stays. A value your own Worker entry puts on `globalThis` is not seen by its programs either: pass it in `env` (ADR-0675).
- A dependency snapshot of a project whose Rollup gets its twin (Rollup ≥4.67.5) or whose esbuild or lightningcss rifty picks again is made again: the lock entries only rifty's packages ask for and that stay off disk need no caller pin (ADR-0399 note 2026-12-26).
- An idle guest file write is applied and answered in the turn it arrives (0 microtask turns, was 19); behind any queued package, project or catalog operation it keeps the queued path and its order (ADR-0667).
- Source Control no longer shows `package-lock.json` as a change for a moment while a starter's first install ends.
- `pkill -f vite` or `pgrep -f server.js | xargs kill` in any terminal, or from a program, ends another terminal's program and the dev server `project.run()` started.
- The terminal's `ps` lists the children of one process: `ps -o pid --no-headers --ppid <pid>`.
- SQLite's wait for a lock is no work in `process.cpuUsage()` (ADR-0681).
- No-COI: Stop during an `npm install` started by a program keeps the Worker (`worker: 'retained'`). It was replaced when Stop met one of rifty's own disk reads or hashes.
- A no-COI project command and `runBin` are no longer ended after 600 s: a server, a watcher or a long build lives until its work ends, as in Node. From outside, a Stop ends a project command, `sandbox.restart({ preview })` a `runBin`.
- A no-COI project command under `timeout` gets the signal: `process.on('SIGTERM')` runs, without a listener the program ends (143, 137 for `KILL`).
- `node app.ts` runs in the terminal. New asset `amaro.wasm` beside the worker chunks (1 MB gzipped): serve it with them, as `zlib.wasm`; the first `.ts` file a program runs reads it.
- No-COI project commands: Stop is Node's SIGINT default action, `exit()` beside a listening server reports its status, and files survive the Worker's replacement.
- No-COI: after a `runBin` that exited, the page's `runtime.eval` starts servers, requests and ticks again.
- No-COI project commands: a server the page opened with `runtime.eval` no longer holds every command open, and a command that ends closes only its own ports.
- The Workbench owner stays 250 ms after a Worker it ended before its own end, so `workbench.close()` over a live run (alone or after `project.close()`) no longer leaves the owner thread until reload. Cost: `workbench.close()` over a live run takes ~250 ms longer.
- Workbench and no-COI SDK guests' descriptors are files their owner holds: they survive a rename, an unlink and a replacement by any process, and close when the process exits or is killed (what a command left open in the no-COI SDK's own realm stays open, as before). A read-only package's file opened by a guest refuses changes with `EROFS`.
- A project’s programs go on while `npm install` runs, as beside npm: files are written, timers fire, servers answer, processes start. As before, a program that writes to that directory’s `package.json`, `package-lock.json` or `node_modules` (`node_modules/.vite` and `.cache` too) stands still until the install ends; now it stands alone.
- An archive imported while an install runs its packages’ scripts no longer stops both.
- A page’s save followed at once by a program’s write no longer ends the project with “Project VFS journal ended at …”.
- Without cross-origin isolation, a program that ends closes its path sockets; the next one in the same command finds a stale entry, as in Node.
- No-COI: an async `fs` call made after a program began to exit (a promise job of its `'exit'` listener, or one queued behind `process.exit()`) no longer runs at the end of the next program, where its relative path overwrote or deleted that program's file. It is dropped with the program that made it.
- A sh file's Worker runs the whole shell language and its programs on the process's own stdio; `exec node --option file` and `exec node` with a program on stdin run (were `child_process.sh.exec-node-option`, `child_process.sh.exec`).
- No-COI: a child process with a listening server stays up until the server closes or a signal ends it, and answers the project's other processes on its port, as in Node; a server in a project command's own process answers its children. `concurrently "node server.js" "node client.js"` works. The page still has a preview only of the port `startBin` returns.
- No-COI `runBin`: a listening server holds the bin until it closes, and a bin that exits with its server open frees the port. One that exits with a request open replaces the Worker, as a lost `process` slot does: `runtime.eval` state is lost, and the run takes about 2.5 s in the dev build.
- A no-COI project command that calls `process.exit(n)` beside a live child process ends with status n, as in Node, and keeps its Worker; it was `failed` with no status.
- No-COI: what an `'exit'` listener queues also runs before a command's child process and a `startBin` that has not listened yet end, as in Node.
- `npx tsc` and `tsc` in npm scripts of a TypeScript `^7.1.2` project work with the built-in and the original npm, with and without COI (ADR-0614 §TypeScript 7).
- Without COI, files, directories and links keep their times when the Worker is replaced (after `npx` of the original npm, for one): `tsc -b` no longer rebuilds an unchanged project.
- Without COI, a program started from the built-in npm's `node_modules/.bin` file is found as the package's own for load-time twins.
- A server in a `worker_threads` thread answers its main thread and other processes; it was `ECONNREFUSED`. (ADR-0671)
- The port of a `node-server` project answers other processes and threads as the entry listens, not once the entry has run to its end; a server that takes that port over no longer gets a request twice.
- `node:vm` contexts run on the `host` engine by default; `quickjs.wasm` is read only by a program with `__RIFTY_VM_ENGINE=quickjs`. `checkSandboxSupport`: `nonCoiVmEngine: 'host'`, was `'rewrite'`, which throws.
- `npm install`: a signal while packages' scripts run ends it as npm (COI). A program's npm lets the scripts end; `kill %1` of `npm install … &` ends the script. Then the install is undone, npm reports the signal and exits with 1. A second signal ends npm at once.
### Fixed

- Source Control: `discard` of a path refuses when it would delete an untracked or ignored file that stands in the way. Such a file is in no commit.
- Persisted projects commit installs in far fewer OPFS replica batches (ADR-0643); a terminal command's end admits what it wrote at once, so back at the prompt its writes are in the commit in flight or queued right behind it. README §Persistence policy states the window: without a barrier OPFS commits are spaced 100 ms apart, so a write that follows the last admission by less than 100 ms is admitted when 100 ms have passed since that admission, on the owner's timer, or when the commit then running lands if later.
- Ctrl-C in a terminal runs the program's `process.on('SIGINT')` listener, for the program and its child processes, and the program decides how it ends: Express and Nest close, Vite removes its lock, `&& next` runs after exit 0. With no listener: status 130. A second Ctrl-C is delivered again; `Ctrl-\` (SIGQUIT) ends a stuck program (ADR-0651).
- `ProjectTerminalRun.stop()` is SIGTERM and a closed terminal SIGHUP, both with a listener's two seconds before the hard end. New: `ProjectTerminalRun.signal()` and `ProjectRun.signal()`.
- Ctrl-C or `Ctrl-\` while `npm install` runs a package's script ends the script: npm reports it (`signal SIGINT`), puts `node_modules` back, exits 1, and the rest of the line runs, as with npm 11.
### Fixed

- `npm run <script>` prints npm's banner before each step: a blank line, `> <name>@<version> <event>`, `> <command>`, a blank line; with `--json` on stderr.
- New asset `vm-engine.js` (11 KB gzipped) beside the worker chunks: serve it with them, as `zlib.wasm`. A program's first `node:vm` context on the `host` engine reads it.
### Fixed

- A commit from the source control panel takes `GIT_AUTHOR_DATE` with a zone, in ISO 8601 or RFC 2822; before, such a date silently became the current time.
- The author and the date of a commit from the source control panel are read at the commit, not when the project opens: a changed `user.name` counts at once.
- `npm ci` in the terminal and from programs: npm 11.21.3's checks, a clean `node_modules`, scripts, and an untouched `package-lock.json`.
- A package's install script is a descendant of the npm a program started (`ps`, `process.ppid`), with COI.
- `npmImageMode: 'fallback'`: rifty's npm keeps installing and running scripts, and the original npm 11.21.3 answers the commands it does not have (`ls`, `view`, `outdated`, `config`, `pkg`, `npm run` with no name, `npm create` …). The first of them downloads the image. Commands that change the tree behind rifty's record (`update`, `dedupe`, `prune`, `rebuild`, `link`, `audit fix`) are refused by name.
- Programs find `npm`: `exec('npm run build')`, `spawn('npm', …)`, `npm_execpath`, with COI also `execSync('npm …')` and the process of a server project's `npm run dev`. Before, ENOENT.
- `npm install` gives npm's tree and lock (ADR-0665, see `@riftydev/npm-client`). A project saved with a lock of an earlier rifty opens; restoring its packages and `npm install` ask to delete `package-lock.json`.
- `npm install <name>@<no such version>` says what npm says: `No matching version found for …`.
- An open with a changed `package.json`, and the first `npm install` after it, keep the dot entries of `node_modules` (`.cache`, `.prisma`), as npm does. They went with the old tree.
- `--legacy-peer-deps`, `--strict-peer-deps` and `--force`, from the command line, `npm_config_*` or the project's `.npmrc`, place peers as npm does.
- `npm install` and `npm uninstall` started by a program install in its directory: `exec`, `execFile`, `spawn`, `sh -c`, `npm_execpath`, with output on the way and signals as npm’s. `npx create-…` packages can install what they make.
- npm install and uninstall take `--prefix` anywhere, also as `-C`, and make its directory. A `package.json` they make holds the dependencies alone, as npm’s: no `rifty-project` name.
- npm install takes `--no-progress`, `--prefer-offline`, `--force` and `--cpu=wasm32`.
- `npm config get registry` and the other original npm commands take the registry of the project’s `.npmrc` before the connected one.
- `npm install` runs install scripts of packages and of the project (`prepare` too) in npm’s order and environment; a failed script gives npm’s report and exit code, and that of a required package leaves the project as it was.
- `allowScripts` in package.json: `false` keeps a package’s scripts from running; npm’s warning names the packages nobody has decided on.
- `npm run` gives scripts npm’s whole environment: `npm_lifecycle_*`, `npm_package_*`, `npm_config_*`, `INIT_CWD`, `node_modules/.bin` of every directory above.
- Without COI `fs.rmSync` and `fs.renameSync` of a directory with an installed project no longer fail with `EPERM`.
- `ignore-scripts` and `registry` in `.npmrc` and `npm_config_*` are read as npm reads them: comments, quotes, `${VAR}`, repeated keys, values npm drops as invalid.
- Terminal jobs are processes: `ps` lists them, `$!` is their pid, and `kill <pid>` from any terminal reaches them, another terminal's programs and a dev server started by `project.run()`, whose `exited` then settles.
- `kill <pid>` in a command that a program waits for (`execSync('kill ' + child.pid)`) reaches the terminal's processes.
- **Behaviour change:** a run's `exited` names any signal that ended its program: `{ code: null, signal: 'SIGKILL' }`, where it was `{ code: 137, signal: null }`.
- `terminal.run('', { stdinIsTTY: true })` is Enter at the prompt: the shell tells of the jobs that ended. Without `stdinIsTTY` an empty line is a `TypeError`, as before.
- The process of a node-server template has one `createRequire`, the loader's; its own copy ignored the options of `resolve`.
### Changed

- The bundled `isomorphic-git` is 1.45.16. 1.38.5 held a fragment under LGPL-3.0-or-later (`@zenfs/core/path`), in the packages since 0.7.0.
- A server the program `unref()`ed no longer keeps its process running; `ref()` restores it.
- A server a `worker_threads` thread listens on keeps the thread, as Node's, until it closes or is `unref()`ed.
- No-COI project commands and `runBin`: what an `'exit'` listener queues at a natural exit (a promise job, the rest of an `async` listener, a tick once a guest deleted `process._exiting`) runs before the command ends, as in Node: its output, its files and its `process.exitCode` are the command's. Before, it was dropped, or a tick printed or not by timing.
### Fixed

- `dist/THIRD_PARTY_NOTICES.md` has every license text of the Node code in the package: Ada's (MIT) and ICU's (Unicode-3.0) were missing.
- Processes and worker threads start sooner in Chromium: the kernel Worker (`kernel-worker.js`) is now a small file that loads the kernel with `import()`, for which the browser keeps compiled code between starts; before, every start compiled it again (numbers in the PR). No gain in a private window. There is one more request before the kernel's other files: once where the hashed files are served `immutable`; on every start where the host revalidates them or forbids caching, and there a slow network (about 100 ms a round trip) can cost more than the kept code saves. Serve names with a content hash as `Cache-Control: public, max-age=31536000, immutable`. When the kernel fails to load, the process's error now says so (`Failed to fetch dynamically imported module: <url>`; exit 1, as before).
### Added

- Programs in the isolated Workbench start any command synchronously; the owner runs it under the project's package admission and mutation guard.

### Fixed

- A dev server's own process runs `exec('git …')` and other shell commands. Before, they were `ENOENT`.
### Fixed

- COI: programs that wait for a child and exit with it (`cross-env`, script runners) leave no Worker behind (#1412), and a child's file, SQLite and process requests no longer pass through its parents (ADR-0666).
- COI: a server started with `spawn` answers while its parent waits in `execSync('node client.js')` or for a SQLite lock, whatever its handler does: reads files, starts or ends a `worker_threads` Worker. Before, both waited for each other. Not yet a server started through a shell (`exec()`, `shell: true`).
- COI: a line a `worker_threads` Worker of a `spawn` child writes to stdout or stderr (pino's transports do) no longer waits for the child's parent, nor is lost when the parent, blocked meanwhile, then ends the child.
- A `worker_threads` Worker of a project's dev server (`project.run()`) runs while the server waits for it in `Atomics.wait`, and reads the project's files at the project's paths (ADR-0647).
- A program waiting for an SQLite lock (`timeout`) lets its child process end the `worker_threads` Worker that holds the lock.
- New asset `node-glob.js` beside the worker chunks: serve it with them, as `zlib.wasm`. A program's first `fs.glob` or `path.matchesGlob` reads it; without it only that call fails, by name.
- Terminal npm takes `loglevel`: `--silent`/`-s`, `--quiet`/`-q`, `-d`…`-ddd`, `--verbose`, `--loglevel <level>`, `npm_config_loglevel` and the project's `.npmrc`, before or after the subcommand; a script's own `npm` runs at the same level.
- `npm run <script> <words>`, `npm test <words>`, `start`, `stop` and `restart` give the words to the script without `--` too, as npm does; `--prefix` and `--workspace` after the script name are refused instead of ignored.
- Terminal npm: `npm uninstall <pkg>…` (also `rm`, `remove`, `un`, `r`, `unlink`) takes packages out of `package.json` and `node_modules`, with what only they needed and their commands, as npm 11 does. `package-lock.json` is what npm writes.
- Terminal npm: `npm install <pkg>` and `npm uninstall <pkg>` keep the indent and line ends of `package.json` and sort its dependency sections, as npm does.
- The terminal's `node --help` and `node --v8-options` (before: `NotImplementedError`).
- What an `async` `'exit'` listener does after its first `await` is no longer lost at a natural exit (COI): its output, its files, its `process.exitCode` and its throw are the process's, as in Node. Once `'exit'` began, what a thread, a child, a signal or the terminal brings no longer reaches a listener.
- In the terminal `$UID` and `$EUID` are the account's id, the one `process.getuid()` gives.
- The no-COI owner's start set takes of io only what its start graph names (`NotImplementedError`, the host's fetch, guest cpus, page memory) and what shares `internal/primitives` with it; events, `Buffer`, primordials and the rest come with what runs a program, beside opening (ADR-0620): stock start set −81.1 KB min / −26.5 KB gzip, the frontend-build set −80.4 / −26.2; same files requested per stage. The tier projection of a dependency snapshot encodes facade text as UTF-8 base64 without io's `Buffer`, the same bytes.
- No-COI project commands: `xargs -P` runs one process at a time, as they share one realm.
- A page opened beside an already active service worker gets its control: before, Workbench waited for a controller until its timeout and failed. That happens after a hard reload (Shift+Reload), and after an unregister and a reload while another tab or a starting worker of the origin was alive. The active service worker is now asked to claim the page (`SW_CLAIM`), and a newer one is looked for and let in first, as on a controlled page (ADR-0642). Serve the new `sw.js` with it.
- Programs and `node -v` in the terminal report Node 24.16.0 instead of 24.0.0; the original npm now offers its update to 12.2.3, as on that Node (ADR-0345 correction 2026-12-23).
- Negotiate the SW v8 per-SW-instance `transportErrorToken` in `proveRiftyServiceWorkerControl` (refusing stale v7 or tokenless controllers), forward out-of-band `transportError` provenance in `mountPlaygroundPreviewBridge`, and update preview readiness (`workbench-browser-owner`, ADR-0265 §Correction) to verify responses via `verifyPreviewUpstreamResponse` (refreshing on SW idle-thread restart or controller replacement) so any real upstream HTTP response settles ready while `!(status >= 100)`, unverified controllers, and rifty-synthesized SW/bridge 502/503 errors fail readiness.
- Terminal npm: `npm install --ignore-scripts` and `npm run <script> --ignore-scripts`; `npm install bcrypt` works and saves `bcrypt`'s own range.
- The terminal's `node` and the no-COI project command take Node's options before a file: `-r`, `-C`, `--env-file`, `--check`, `--no-warnings`, `--max-old-space-size`, `-p -- <file>`, and those of a file's `#!` line; `NODE_OPTIONS` applies (before: `bad option` or `workbench.node.preload-context`).
### Fixed

- Stage, unstage, discard and commit in the Source Control panel take turns with the `git` of a program or a second terminal, so neither loses the other's change.
- The `dist/assets` worker graphs (owner, kernel, node, dev-server, TypeScript and the no-COI toolchain worker with their chunks) are now published whitespace-minified. Each Worker started from them (`node`, an npm script, a child process, a worker thread) starts sooner (Chromium numbers in the PR). Only whitespace, comments and optional semicolons are removed; identifiers are not renamed, so names, `.name`, `length`, parameter names and frame names stay as before. Two things a guest can see change: the `String(fn)` text of rifty-bundled functions (whitespace, comments and optional semicolons dropped; it was esbuild's print before, not Node's source), and the line:col positions of rifty frames. There are no source maps, as before. File names and entries are unchanged, and chunk hashes differ. `sw.js` and the `support-*.js` probes are unchanged.
- A Node program's `new Worker(source, { eval: true })` starts from the source its launch carries.
- `dist/assets`: the generated esbuild runtime imports io's `internal/primitives` itself; the worker build no longer resolves its root io import there. Same binding, same files per stage.
- A package whose WebAssembly build cannot be fetched without a connected registry (`twin-catalogue.<package>@<version>.delivery`) says what to do: set `registryOrigin`, or run rifty's `npm install`.
- New asset `zlib.wasm` beside the worker chunks: serve it with them, as `node-crypto.wasm`. A program's first compression reads it.
- **Breaking:** `globalThis.__RIFTY_ASSETS_URL`, the URL of another directory for both files, replaces `__RIFTY_NODE_CRYPTO_WASM_URL`, which is no longer read.
- Without `zlib.wasm` a project still opens and git works: only the program that compresses fails, by name.
- A program sees `process.stderr` as no terminal under `2>file`, `2>&1 | …` or `npm run x 2>/dev/null`.
- A project dev server's stderr reaches the command's stderr (was: its stdout), so `npm run dev 2>err.log` separates them.
- Fixed: the first open after a deploy of the host page could hang and fail about a minute later,
  because Chromium lost the owner Worker's script request while the new service worker took the page
  over. The first open on a page with a service worker now checks for a newer one and lets it take
  over first (at most 5 s; offline it goes on at once). Costs one extra request for the service worker
  script per page load (ADR-0642). Not covered: a new service worker that requests still running through
  the old one hold back for more than 5 s, the no-COI SDK, and a deploy that another tab brings in
  while this one is starting.
- `openProject` no longer rejects when a project's packages cannot be restored: a lock from an older rifty, a broken lock or `package.json`, an unreachable registry, a range nothing satisfies, storage refusing the write. The project opens with its files, lock and old `node_modules` untouched; `workbench.health` reports `degraded` with the new scope `packages` and the command that repairs it, and `run()` repeats `npm install` visibly. Storage that runs out while packages are being written is reported the same way; then the old `node_modules` may already be gone from disk. A project saved by 0.12.0 opens after an upgrade; `rm -f package-lock.json && npm install` in its terminal restores its packages (ADR-0635).
- Opening a project writes none of its files; `node_modules` and the install record are the Workbench's. One exception: an open that installs packages writes `package-lock.json`, as `npm install` does. If `package.json` or `package-lock.json` is a symbolic link, an open installs nothing, and says so when the packages need restoring; `npm install` in the terminal still does.
- An `npm install` that fails before writing no longer removes the old `node_modules`.
- Reopening a project after `npm install <package>` in the same Workbench no longer installs everything again.
- `npm install <pkg>` without a version no longer takes a deprecated `latest` when the package has another release, as in npm: `npm install @types/uuid` installs 10.0.0, not the 11.0.0 stub. `<pkg>@latest` still does.
- A template whose deploy pins an Eddy bundle (`VITE_RIFTY_EDDY_PINS`): the first install no longer takes the bundle's version when the request is not the template's own, as `npm install <pkg>@latest` or edited ranges and overrides.
- The second pnpm process of a Workbench session runs pnpm.mjs (11.5 MB) from the first one's transform plan instead of transforming it again (ADR-0631); only realms the owner starts use the store: worker_threads and child processes a guest starts asynchronously transform as before. The store lives in memory while the project is open, holds at most 16 MiB and serves only modules at paths a guest of the project can write.
- A Vite 8.4.1 dev server starts again after a stop, and after a page reload of a stored project; before, the second start ended with "Found another Vite dev process for this project".
- A pid a stored project kept names no process of a later session: the owner counts pids from the clock (limits on start rate and clock: ADR-0634).
- A program ended by a signal other than SIGINT or SIGTERM ends its run with status `128+n`; before, the run failed.
- No-COI resident bin: a bin that ends before it listens (exit, throw, unhandled rejection, nothing left to run, an unsettled top-level await) ends the start at once with Node's exit code; before, `process.exit()` or a fatal rejection left the start pending for good, and an empty loop waited 10 s. A bin that ended has its files flushed (10 s at most) before the Worker closes. Its fd 1/2 bytes reach `runtime.on` as written, without an extra `\n` per write.
- New asset `node-crypto.wasm` beside the worker chunks: serve it with them (`connect-src` under a CSP). A program's first `createPrivateKey`/`sign`/`verify` reads it; one that is not served fails that call by name and URL. `globalThis.__RIFTY_NODE_CRYPTO_WASM_URL` names another place.
- Terminal and no-COI project commands run the program on stdin: `echo "console.log(1)" | node`, `node - a b < prog.js`; `node -e` runs ES module source. `node` alone in the terminal, Node's REPL, throws `NotImplementedError('workbench.node.repl')` instead of a missing-entry usage error.
- `projects.vite()` with no Vite config and no Vite version no longer gets a hidden `/vite.config.js` (`optimizeDeps: { noDiscovery: true, include: [] }`, `server: { hmr: false }`): stock Vite runs, so CommonJS dependencies are pre-bundled (a plain React project renders instead of a blank page) and HMR works. A durable project of that shape saved earlier needs the recovery in the Vite 8 default's note.
- With an npm image configured, cross-origin-isolated Workbench guests (programs, `npm` and its `npm run` children, `child_process` children, `worker_threads`) answer metadata reads under the npm image (`/usr/local/lib/node_modules/npm`: `stat`, `lstat`, `exists`, `readdir`, `readlink`, `realpath`) from an owner-published shared-memory mirror instead of one sync-RPC each (ADR-0628). Before the image mounts and on hosts without growable shared memory, the owner answers as before.
- The no-COI owner fetches Node's stream stack (io's `streams/host.ts` and the generated stream core) with what runs a program, beside opening, not in the start set `ready` waits for (ADR-0620): its start graph imports io's `internal/primitives`. Same files requested per stage; streams, pipes, stdio, zlib and net unchanged.
- `dist/assets`: the generated esbuild runtime keeps its root io import (install-artifact identity); the worker build resolves it to `internal/primitives`, the same binding, so files per realm entry and stage equal base's (backlog `distribution/coi-realms-io-one-file-at-rebake`).
- `WorkbenchOptions.maxCpus`: guests see `min(host logical cores, maxCpus)` CPUs, default 4 (was every host core), in programs, child processes and `worker_threads` Workers; invalid values reject before deployment effects. ADR-0629.
- A Node Worker (each `node`, npm lifecycle script, worker thread) no longer loads the `Shell` and git at start: its program graph is 1915580 → 1433196 B min, 615462 → 464414 B gzip; they load on a first `sh`. The worker asset build fails if they return.
- The no-COI owner fetches the kernel's process manager and Worker stdio with what runs a program, beside opening, not in the start set `ready` waits for (ADR-0620): its core takes the handler table from `@riftydev/kernel/internal/rpc`. Same files requested per stage; processes, stdio and IPC unchanged.
- The kernel, no-COI owner and no-COI child worker entries list the readline group (ADR-0616): behavior unchanged.
- The no-COI owner's program list and child entry state their `fetch` part (ADR-0622; a capability apart from net, provisional and reversible): the stock owner and child hand Node's (`nodeFetch`), as before; a set may hand `fetchAbsent` (the frontend-build set does). The kernel worker entry hands Node's to `installNodeRuntime`.
- Workbench terminal: a session's programs see `TERM=xterm-256color`, `COLORTERM=truecolor`, `LANG=en_US.UTF-8`, as a terminal on an xterm.js emulator gives: pnpm (chalk) prints in colour, npm draws Unicode trees and `npm pack`'s 📦. A user's `TERM=…`, `LANG=… cmd`, `env -u` win; a bare `TERM=…` persists across reopen. Runs with no terminal (SDK `run`) are unchanged (ADR-0624).
- Built-in npm (no npm image): a script's `sh -c` line gets the env `npm` received, HOME set as npm sets it (`env.HOME || os.homedir()`); `env -u TERM npm run x` no longer brings TERM back, `env -u USER` no longer brings USER back, `env -u HOME` gives the account home (the no-COI SDK too).
- The no-COI owner takes net (registry route, resident bin and its preview, listening ports) as a value its program module lists (ADR-0622); the stock module lists it, from the same chunk. A composition without it: `sandbox.toolchain.startBin` rejects with `NotImplementedError` naming the 'net' capability before it claims the realm; a project command waits on no port. `vfs-snapshot-port` takes `channelNameFor` from `@riftydev/io`, no longer from `@riftydev/net`.
- The no-COI owner composition's `opfs` part: the stock owner hands OPFS storage in, unchanged; a composition without it runs in memory and reports "OPFS storage is not in this sandbox: add the 'opfs' capability" (`sandbox.vfs.reason`) for omitted or `preferred` storage, and rejects `required` with `StorageCapabilityError` of that text. The installer reads the OPFS store's persistence check off the store instead of importing the OPFS class. Modules take `@riftydev/vfs` values from `/internal`, which links no OPFS code, so a bundled stock no-COI sandbox carries OPFS in its owner chunk only (the child and lazy modules no longer link it).
- `ProjectTerminalRun.unread`: a `stdinIsTTY` run's terminal input no program read (lines, the pending line, raw bytes), at its end, then the writes the run ended before the owner took (in order; an INTR among them discards all before it); empty for a pipe run, a hang-up, or a run with a write of unknown fate (its ack deadline passed or the transport failed: typeahead dropped, as before). `run(line, { stdinIsTTY: true, typedAhead })`: the rest after the line a host runs, held unechoed as that run's one line, as n_tty. A host plays the prompt with them, as bash's readline under a PTY. A failed line (`pty:exit.error`) still hands its rest; `typedAhead` without `stdinIsTTY` throws `TypeError`.
- `unread` comes only from an admitted run's exit (a failed line too) that was never stopped; a stopped run, a refused exec or a hang-up hands nothing, and `stop()` rejects pending writes as before.
- The no-COI owner core takes its builtin groups and optional parts (npm installer, project command) from a composition (ADR-0622). The stock owner lists everything: the same files under the same names, the entry and child loads unchanged; siblings within one module's static imports are asked, and shared chunks' modules evaluate, in another order (ADR-0622 §Consequences). An op whose part a composition leaves out throws `NotImplementedError` naming the capability.
- pnpm 11.29.1 (`latest-11`) installs globally and runs `pnpm add express` in the Workbench terminal: a named import of any name Node v24.16.0 exports from a builtin links (see `@riftydev/runtime-js`, ADR-0623).
- Built-in npm (no npm image) runs a script line as npm's `sh -c` line: `exit` in it ends the script with its status (`npm test` in an `npm init -y` project prints its message and exits 1), where it was a `shell.builtin` refusal.
- The terminal's typed line moves to a foreground `node`/`.bin` child only when it reads (typeahead for the next command, raw keys typed while paused in one read, short reads leave the rest of the line), instead of being pushed into its stdin pipe.
- No-COI: applying a dependency snapshot, `toolchain.open`, `runBin`/`startBin` and the restore after `sandbox.restart()` no longer fetch the npm installer (installer, linker, registry client, unpacker, tarball fetch); `npm install` fetches it as before. A Node launch that finds a browser-twin trigger (esbuild, rollup or lightningcss in npm's hidden lock, or `esbuild/bin/esbuild` itself) still loads twin delivery through `@riftydev/npm-client/internal`, and with it the lockfile reader and unpacker, registry or not; with a registry configured, the registry client too.
- The terminal run applies the raw mode of any descendant on inherited stdio and keeps Node's modes per process: a descendant's reset restores the mode at its start, its `setRawMode(false)` (the root's too) the mode from before its raw (ADR-0619 amendment).
- A sh file Worker that `exec`s node posts the terminal start mode at that moment (`startTtyMode`), not at its own start.
- The kernel, no-COI owner and no-COI child worker entries list the zlib group (ADR-0616): behavior unchanged.
- Workbench terminal stdin is a Node TTY (ADR-0619): each run's owner line discipline echoes and line-buffers until the program sets raw mode; Ctrl+C is SIGINT when cooked and `\x03` when raw; Ctrl+D ends input on an empty line. A foreground child's exit, kill or Worker death restores the terminal mode it started in. `pty:stdin` data and EOF are acknowledged when the terminal accepts them, as a PTY master write. Piped and redirected stdin stay non-TTY. An exited foreground child's pending terminal read is withdrawn, so the next command of the line gets the input.
- A `spawnSync` child inheriting the terminal is launched with `rawModeRefused`: its `setRawMode(true)` throws instead of silently leaving the discipline cooked.
- A foreground child's exit withdraws its terminal read before restoring the mode. A run's stdin is the terminal only by opt-in (`ProjectTerminal.run(line, { stdinIsTTY: true })`, `pty:exec stdinIsTTY: true`); without it a run reads a pipe, as before.
- A stage whose stdin is the terminal has a TTY stderr also when its stdout is redirected or piped (`node x > f`, `node x | cat`), as Node: the shell never redirects stderr.
- The COI Workbench runs pnpm's default `#!/bin/sh` launchers from the terminal, `npm run`/`pnpm run` lines and `child_process`, as Linux dash with Node's same-process `exec`. no-COI still refuses them (`shell.script.host`).
- A sh file runs dash builtins in its own Worker and starts no child, so `exec node file` takes the process's stdin untouched; another program before `exec` refuses by name when reached (`shell.script.external-command`). A relative `exec node` entry is taken from node's physical cwd (getcwd), as Node, not the logical `PWD`. `exec` runs the program the script reached (an unexported `PATH`, a file at `/bin/sh` cannot redirect it).
- `ProjectTerminal.close()` during a run hangs it up: the run's stdin ends before the owner waits for it, so a builtin reading the terminal (`cat`, `wc`) no longer holds the session open forever.
- A close while the owner prepares the shell ends the run as interrupted (SIGINT, 130) instead of a failed exit; a Stop there keeps preparation's abort error. A close right behind such a Stop resolves: the failed exit is the Stop's result (`stop()`/`exited`), not the close's.
- A hang-up whose queued terminal input cannot be acknowledged (owner transport fault) fails that close and still disposes the session; `server.close()` still closes every sibling.
- The no-COI toolchain Worker's start set (what ready waits for) holds only what opening, fs, install, snapshot and restore need (bench bundle: 1586.3 → 477.8 KB min). `workers/no-coi-owner-program.ts` and the child's module are fetched from the owner's start and installed after opening, within the startup deadline; install, open, snapshot and restore wait for it to land or fail; project fs does not. A failed or late load is each program's `SandboxProgramLoadError`; restart recovers (ADR-0620).
- `applySnapshot` and snapshot restore keep a TAR snapshot's files as bytes: no base64 encode and two decodes of the payload. The installed-file check before apply writes into its scratch tree only the files it reads, not the whole payload. Same checks, same refusals.
- No-COI `applySnapshot` of the bench project (11.9 MB Brotli, `pnpm bench:no-coi-build` project), median per-pair ratio to the previous code on a loaded machine: localhost 0.45 in memory, 0.59 on OPFS; fast-4g 0.85. Against `npm install` of the same lockfile on localhost: no slower on OPFS; in memory not shown (median 1.04).
- Snapshot apply no longer probes each entry below a directory it found absent or just made: an empty tree costs no `ENOENT` per entry. `entries` progress arrives at each 1% of the total and once all are written, not per entry.
- Original npm in Workbench and the no-COI SDK can validate esbuild with its matching Wasm CLI during postinstall, preserving the installed package and lock.
- Document installing pnpm 11.5.2 through original npm, running Node package commands with symlinked executables, and deciding install scripts with `allowBuilds` in the Chromium Workbench terminal.
- `./no-coi-toolchain-worker` no longer carries code that only runs with SharedArrayBuffer (ADR-0617), in `dist/assets` too, where it has its own chunks.
- Each worker entry lists the Node builtins it carries in one `registerBuiltins([…])` call. Every realm keeps the same modules in the same order (ADR-0616).
- Forward a guest chown retaining its owner as one metadata operation, preserving concurrent chmod changes.
- The no-COI SDK prepares exact-version Rollup and Lightning CSS Wasm bindings from npm hidden locks at Node startup. Read-only cache directories prefixed with `/.rifty-twins+` survive offline reopen.
- `no-coi-toolchain-worker` asks for the whole owner graph in one step instead of three; on a slow network the no-COI sandbox is ready sooner. The owner also fetches the child process's module. Serve its emitted chunks together, as before.
- Child processes after the first start about 20 % sooner over HTTP/2 at 165 ms latency when the files are served as the SDK README §Headerless toolchain says: a hashed name `immutable`, a name without a hash revalidated. Limit: a host that answers 304 for the hashed files too makes a child wait for one more round trip than before. Over HTTP/2 at 165 ms each later child then starts about 90 ms later and the first one about 170 ms later; opening plus the first child is still about 14 % faster. At 40 ms later children are about 10 % faster; under about 90 ms they should stay within 5 % (calculated, not measured).
- A toolchain Worker module that fails to load or throws while loading rejects `createSandbox()` with the reason once the Service Worker registration has settled; it was the startup deadline without one. In a child process it is that process's stderr and exit code 1.
- Keep snapshot and npm image compression on host streams so a snapshot can be reapplied after a toolchain build exits.
- No-COI: the install stamp authority is fetched by an install, no longer before ready; the `npm` command's code by the first command, no longer by `toolchain.install`.
- Share SQLite files across COI commands, child processes and Workers, including OPFS reloads. Refuse existing WAL databases at open.
- Prepare owner-side SQLite file handles and rollback locking across nested Workers.
- Terminal Git operations at the project root keep the mount and unrelated install stamps intact. Reserved stamp paths still stop the operation before worktree writes.
- Workbench terminals can opt in to the original npm 11.21.3 and npx with `npmImageUrl`. The verified image is read-only. Other global packages belong to the project.
- Workbench checks the private `/tmp` and `/home/rifty` directories once per terminal filesystem view. Later project path collisions still raise `EEXIST`.
- Workbench cancels queued guest launches when their caller exits, their terminal run stops, or their project closes. A refused close leaves the project usable.
- Ship a verified npm 11.21.3 filesystem image for opt-in no-COI SDK commands.
- Workbench skips unrelated install stamps for single, link-free file edits. Editing `src.js` now succeeds even when a `node_modules` link points to the virtual guest `/home`. Removing or renaming a tracked file or symlink avoids a full owner index scan.
- The Git panel shows files previously hidden by a symlinked `.gitignore` and honors excludes in a separate Git directory.
- COI Workbench loads same-version Rollup and Lightning CSS Wasm bindings on demand for original npm trees. Configure registryOrigin and registryUrl. Verified bindings persist outside the project.
- The lazy `sql-wasm.wasm` host asset now includes the SQLite VFS entry points. The filename and deployment option stay unchanged.
- No-COI `install` and `runBin` no longer fetch the shell and git; the first command that needs them does.
- Workbench sends only changed directory versions for guest writes under nested excluded directories such as `app/node_modules`. Files and open documents still update before the guest receives its reply.
- Faster file-heavy Workbench commands such as npm installs. The owner sends inspected page updates without walking each message for guest clone marks.
- No-COI commands and `runBin` discard process patches such as graceful-fs’s cached cwd. Irreversible changes retire the Worker after a successful flush.
- A `watchFile` listener added during a shared poll is removed when its no-COI command ends.
- Guest programs can extract npm tarballs with tar and minizlib on the Workbench. The SDK cancels outstanding zlib work at process exit.
- Add optional `packageAcquisition.registryOrigin` for credential-free guest requests through the configured registry URL.
- Give each no-COI shell command fresh stdio streams. Forward redirected input, EOF and output write callbacks.
- The Workbench Git panel groups automatic refreshes during bursts of file writes. An idle edit still triggers an immediate full refresh. Explicit operations and close drain pending updates.
- Run inherited synchronous Node programs on the caller’s mounts with live terminal I/O and package admission.
- Workbench terminal redirects and pipes preserve binary output from foreground Node programs and installed bins. Terminal listeners keep a leading UTF-8 BOM.
- Keep the last valid Git snapshot and report degraded source control when history fails validation. Refresh rejects until the history is readable again. Applied commits still return their IDs and completed archive imports invalidate open documents.
- COI terminal programs and their nested children can use `execSync` with piped stdin without hanging on EOF or consuming the caller's input.
- Workbench validates SCM changes and history directly into frozen snapshots, avoiding an intermediate copy on each owner and page inspection.
- Workbench guest writes to one visible file can now update Files without resending unrelated files. Each write still publishes before its reply. Files subscribers receive the complete listing, and SCM refresh behavior is unchanged (ADR-0611).
- Retained HTTP clients keep the final guest environment when a no-COI command ends.
- No-COI commands and installed bins restore their own `process.arch` and `process.platform` descriptors on exit. An irreversible change retires the Worker. Use the matching v8 toolchain SDK.
- **Breaking for per-entry custom-bundler compositions:** removed the partial per-bundle global reinstall helpers (`installBundleLocalBuffer` and `installBundleLocalCwd`) from the Workbench worker bootstraps (`worker-runtime-globals.ts`, `workbench-owner-bootstrap.ts`, `node-entry-main.ts`, `dev-server-child-bootstrap.ts`, `ts-lsp-worker-entry.ts`) and added `assertSingleRuntimeRealm()`, which throws loudly at child boot (`two copies of the rifty runtime in one worker realm: bundle all worker entries in one ESM splitting graph, or use the published dist/assets`) instead of running a split runtime. Custom bundlers remain supported when all worker entries share one ESM splitting graph (see `buildWorkbenchWorkerGraph()` and `packages/workbench/README.md`).
- Dev-server children keep Node globals and the original guest environment when `__RIFTY_WASI_WASM_URL` is set.
- A guest write the Files view and SCM cannot see no longer costs a project publication or an SCM refresh: writes to `/tmp`, `$HOME`, the owner's private area and gitignored untracked dirs (`node_modules`) publish nothing and refresh nothing; `dist`, `.git` and other snapshot-excluded dirs publish nothing (ADR-0599).
- SCM auto-refresh skips nothing while the repo's `.git` is a link, a `gitdir:` file or holds a link: Git reads its metadata there, outside the repo (ADR-0599).
- After a failed SCM refresh, the next owner revision retries the read even for ignored or private writes. A successful read restores normal skipping.
- Admit COI Workbench child processes (`node`, `.bin`, `execSync`, `npm run`) over unstamped or externally written `node_modules` trees, guest-edited or absent `package.json`, stale/malformed/forged lockfiles, and `/tmp` roots under one unified saved/non-saved rule (ADR-0602), while retaining package FIFO serialization and requiring a trusted install claim plus validated traced lockfile to attach shadow `runtimeBindings`.
- Owner page reads (`atomicFile`/`atomicDirectory`) through a link whose target ends in `/` or `.` ask for a directory there, as the guest's `fs` does: a link to `a.js/` is no file (was: read as `a.js`).
- Symbolic links and permission bits (ADR-0596) through the Workbench: the guest namespace (`/home/project`, `/tmp`, `/home/rifty`) carries `lstat`/`readlink`/`symlink`/`chmod`/`realpath` and modes; a link the owner store meets is followed in the guest namespace, so an absolute target is a guest path and may cross mounts. The owner authority sits on the store (links unresolved for guests, sync RPC and nested Workers) and tracks each link as its own entry; `rm` of a link never touches its target; `cp -r` copies links as links and keeps modes; the no-COI readonly policy applies to the followed path. A recursive `node node_modules/.bin/x` runs through the link.
- `ProjectFileEntry.kind` gains `'link'` with `target` (verbatim, never followed); the project snapshot, `files.snapshot()`/`readdir()` and conflict evidence carry links; `files.readFile`/`readdir` follow a link (on the way and final) in the project's guest namespace, as the guest's Node fs; a read through one carries the version of what it read; a dangling link reads as absent. A page commit a link would carry elsewhere (a link on the way; a write onto a final link) throws `NotImplementedError('workbench.files.<op>(through-link)' | 'workbench.files.write(symlink)')` at the owner; was a version conflict or a raw `ELINK`. `createWorkbenchProjectVfs` takes `publicRoot`.
- Workbench archives, catalog trees, dependency snapshots and the no-COI recovery image carry links (stored, never followed) and permission bits. Workspace and playground archives (incl. scratch recovery) write v2 only when a tree has a link or a non-default mode; v1 readers refuse v2 by version, v2 readers read v1 (0o644/0o755, no links). Dependency-snapshot tars store modes and typeflag-2 links. Package-claim discovery resolves mutation paths through links and never walks one.
- Owner code follows a link the guest wrote in the guest namespace (ADR-0596 §2): its target is read there and mapped back through the active project's mounts — the owner realm's sync mirror (git), package state, owner `npm`/scripts, the TS service child (`RIFTY_GUEST_MOUNTS`); a target no mount covers is `ENOENT`, a mount's virtual ancestor or a `..` climbing a mapped name refuses by name (`vfs.links.realm-target-unbacked`, `vfs.links.realm-target-dotdot`). Was: an absolute guest target read as an owner path.
- Archives and catalog trees carry the root directory's own mode (`''` key). `@riftydev/workbench/playground` exports `PlaygroundScratchRecoveryArchiveV2` and the union `PlaygroundScratchRecoveryArchive` (what `exportRetainedScratch` returns). A file named `__proto__` keeps its mode in an archive.
- The owner follows no guest link into the project's reserved `.rifty` (`ENOENT`, as absent from the guest namespace; was: owner bytes). Every mode table (workspace archive, catalog tree, dependency snapshot, no-COI recovery image) keeps the mode of an entry named `__proto__` or `constructor`.
- A project terminal lists a mount point with `isSymbolicLink: false`, as a stored directory.
- Package-claim routing and the terminal's guest→owner intent projection take a `..` after a link physically (`rm link/../node_modules` revokes the claim where the bytes live); a write intent on a final link routes to its target, as write(2) opens through it; the page mirror walks as Linux (`missing/../x` `ENOENT`, `file/../x` `ENOTDIR`).
- Dependency snapshot tar: a `node_modules` root with its own mode (key `''`) is the `payload/node_modules/` entry's mode and reads back as the root's mode; was a second, noncanonical `payload/node_modules/` entry the reader refused.
- Guest Workers (COI node entry, no-COI toolchain owner and child) install the shell as `/bin/sh` for `child_process` (ADR-0595); the shell loads on the first `sh`.
- The terminal's login env adds `USER`, `SHELL` and `PATH=/usr/local/bin:/usr/bin:/bin` beside `HOME`.
- No-COI project command: fd 1/2 bytes (`fs.writeSync(1, …)`, a child with `stdio: 'inherit'`) reach the command output as written; before, each write became a console line (an extra `\n`).
- Production build: `exec`/`sh -c` in a COI node entry calls back. The program now runs off the entry module's top-level await (`node-entry-main.ts`); before, the lazily loaded shell chunk waited on the entry module, so `exec` never returned.
- `node <file>` (kernel Worker, no-COI child) drains alongside the entry's evaluation: an unsettled top-level await ends with Node's warning and 13 instead of running until stopped (ADR-0594).
- no-COI toolchain realm (project command, toolchain bin): the entry's evaluation is awaited before the drain and a pending import holds the loop, as before (ADR-0594 §7; the shared realm cannot make sure an ended run's code never runs again): an unsettled top-level await does not end, one on unref'd work runs on and exits 0, where Node ends 13.
- The owner store wrappers (project terminal namespace, install claim, no-COI project fs, owner authority) forward `writeFileRangeSync` and `syncFile` with their own refusals and record a range write as a mutation.
- **Breaking:** `projects.vite()` with no Vite version (no `viteVersion`, no `vite` dependency) now declares Vite 8.4.1 instead of 8.0.16, without the `@napi-rs/wasm-runtime@1.1.6` override (still added for an exact 8.0.16). **A durable project defined that way before this release no longer opens: `ProjectDefinitionMismatchError`; deleting it (`deleteProject`) discards its saved files.** To keep it and 8.0.16, pass `viteVersion: '8.0.16'` **and** the `/vite.config.js` earlier releases generated (unless you supplied a Vite config): none is generated any more, so `viteVersion` alone is still a different definition. Its bytes: `export default {\n  server: { hmr: false },\n  optimizeDeps: { noDiscovery: true, include: [] },\n};\n`. With both, the definition is byte for byte the earlier one. A project saved by 0.12.0 also needs its `package-lock.json` deleted **before** the upgrade, while 0.12.0 still opens it (packages then resolve again, so versions may change): this release refuses that lock (`PackageAcquisitionError: package install failed for <id>`; ADR-0543), and once it has opened the storage 0.12.0 no longer can. A project naming no Vite that brings a `package-lock.json` pinning vite 8.0.16 now installs 8.4.1 and rewrites its lock, as npm does with the declared manifest. ADR-0592.
- `ProjectDefinitionMismatchError`'s message says the definition changed since the project was saved and that deleting it (or, where the host offers it, Reset) discards its saved files; a playground scratch whose starter moved says on Save that it cannot be saved, that its edits stay, and that Reset discards them.
- The COI owner reprojects a no-COI lightningcss snapshot fact to the COI range recipe at the baked pin, as it does for esbuild. Install-artifact identity regenerated for the new shadow catalog.
- A dependency snapshot produced by another rifty build is refused by its install-artifact identity before its lock trace is read: "…identity mismatch: it was produced by another rifty build; produce the snapshot again with this rifty". Before, an older catalog's trace reached the lock-trace EBROKENLOCK, whose "delete package-lock.json" exit does not apply to a snapshot.
- Tests: `install-stamp-invalid-manifest.contract.test.ts` asserts a fresh authority's status exactly — `pending` after a prior stamp, `absent` without — and the retired claim's presence by the same; two mutants each red what the old `absent | pending` list passed.
- README: a tarball download failure in the shadow cold-cache refusal names the tarball URL (`Failed to fetch tarball <url>: 404`).
- `produceDependencySnapshot({ encoding: 'br' })` encodes in 256 KiB steps with a posted-message turn between them (same bytes as before): the caller's thread is held for one encoder metablock at a time (about 6 s on the Vite fixture locally), not for the whole quality-11 encode (about a minute). Concurrent Brotli productions are safe: the bundled encoder is instantiated once per realm before any stream.
- Dependency snapshot production and archive base64 run ≈2× faster (LightningCSS replay snapshot 3.0 → 1.5 s, one run, Node 24), and decoding an archive entry past ~100 MB no longer aborts with `invalid array length`: one shared byte-exact base64 helper replaces a per-byte `Uint8Array.from(string, mapFn)` decode and three spread-based encoders in `glue`.
- After a frozen (v5) snapshot on a cold shared cache, `npm install` / `toolchain.install` over the kept lockfile installs: the substituted pin's recorded tarball (e.g. `esbuild-wasm` for Vite 7.3.6) is fetched from the registry, no metadata, lockfile byte-identical. The `EBROKENLOCK` text applies only when the registry cannot serve it, names the download failure, and says to run install again once the URL serves the tarball (else delete the lockfile). ADR-0547 2026-12-07.
- `no-coi-project-command-retire.test.ts`: each row's tsx child is spawned async in its own process group, killed after a timed-out row, under one 10 s bound (EPYC 7763: ≤ 3.9 s); before, `spawnSync` blocked the 5 s timer and a hung child failed only at spawnSync's own 60 s.
- `dep-snapshot.test.ts` "restores lockfile replay bytes…": a 10 s bound measured on EPYC 7763 (≤ 2.9 s) instead of the 5 s default.
- Tests: the catalog crash-recovery rows (12 s), the legacy-catalog lazy-adoption fault rows (12 s) and the dep-snapshot tar-refusal rows (10 s) carry budgets measured on EPYC 7763 or a local CPUQuota=50% scope that reproduces it (5.6 s, 5.8 s, 4.5 s; ≥ 2×) instead of the 5 s default. No product change.
- Playground `firstMaterialization: { kind: 'install' }` takes an optional `lockfile` (npm package-lock text, v3 — what rifty replays) that the project's first `npm install` replays; define rejects a lock whose root does not equal the final package.json, and an already-installed project refuses a supplied lock (ADR-0586). Definition identity is unchanged.
- Project definitions, documents and owner-VFS byte copies are explicit copies: a Buffer passed in (its `slice` a view, as Node's) no longer changes a snapshot or its identity after the fact.
- No-COI toolchain installs (`sandbox.toolchain.install`, project `npm install`) fetch tarballs through the configured `registryUrl`, as the COI install does: absolute upstream `dist.tarball` / lock `resolved` URLs are routed through it. Was: metadata through the route, tarballs straight from `registry.npmjs.org`.
- Tests: the companion-producer contract rows carry a declared 12 s hang guard (≥ 2× their CI maximum, 5.2 s) instead of the 5000 ms default they timed out on under runner load; no product change.
- Manifest `repository`, `homepage` and `bugs` name `rifty-labs/rifty` (the repository moved there on 2026-12-06); npm provenance compares `repository` with the publishing repository.
- A node program's natural exit (kernel `node <file>` and execSync children, worker threads, the no-COI project command and toolchain bins) is the runtime's `exitNodeProcessNaturally`, not the captured `exit()`: a guest that sets `process._exiting` no longer suppresses `'exit'` (Node emits it whatever the property holds). `NodeLifecycleDeps.exitNaturally`. Rows: `exitingFlagCases` in `tests/browser-unit/fixtures/process-lifecycle-cases.ts` (COI `owner-node-process-lifecycle`, no-COI `no-coi-process-exit-status`).
- Consumers bundling Workbench must target ES2022 or newer (ADR-0580, `docs/public/sandbox-support.md`): the `@riftydev/io` it bundles carries Node's `node:events`; esbuild lowering class fields below ES2022 (Vite 5.4's default dev pre-bundle target `['es2020','edge88','firefox78','chrome87','safari14']`, bare `es2020`/`es2021`) emits a chunk that throws `SyntaxError: 'super' keyword unexpected here` on load — in Workbench «TypeScript language-service child exited (code 1)». Set `optimizeDeps.esbuildOptions.target: 'es2022'` (the playground's Vite configs do).
- A no-COI `node` command that left `Error.prepareStackTrace`/`stackTraceLimit` in a state the realm cannot put back (a hook set then `Error` frozen, a sealed or non-extensible `Error`) reports its own status, exit code and flushed effects; the realm is replaced from its activation state for the next command (`retire`). An attribute-only change is put back. A later in-place `node` in the same shell line runs on when only `Error`'s attributes or extensibility changed (it sees them, as before; a sealed or non-configurable but writable slot gets its value back) and is refused (`NotImplementedError('no-coi.nodeAfterRetiredRealm')`, naming the slot and what happened) when a slot's value could not be put back.
- The no-COI toolchain owner realm, where `node` runs in place, starts with Node's default `Error.prepareStackTrace` (ADR-0581), and each in-place process ends with it restored.
- The dependency snapshot tar reader moved to `@riftydev/npm-client` (internal), shared with `@riftydev/isolate-host`; same acceptance and messages.
- `OwnerVfsAuthorityImpl`, `createNoCoiProjectFs`, `InstallClaimFs` and `ProjectTerminalFsSync` serve `readFileRangeSync` (ADR-0576): forwarded, the owner wrappers copy the range only (were whole-file `.slice()` per fd read). `SyncMirrorVfs.openReadable` reads only its window, one snapshot at open as before, with no copy of its own; it validates its window as `MemoryVfs`/`OpfsVfs` (`chunkSize: 0`, `start > end`, a negative or fractional `start`/`end` are `RangeError`s; were an empty stream or `TypeError`).
- `dist/THIRD_PARTY_NOTICES.md` lists every package bundled into `dist/assets` (49 npm packages, the generated undici/TypeScript/esbuild-wasm/Node `url` sources, the copied `quickjs.wasm`/`sql-wasm.wasm` packages) with their license texts; each asset ends with a link line to it. Was: no notices.
- No-COI project commands: a `node -e`/`-p` invocation's `[eval]` globals (`require`, `module`, `exports`, `__filename`, `__dirname`) end with it — restored once the process ends (normal exit, throw, `exit()`, a settled Stop) — so a later `node` no longer sees them and a guest value under one survives unchanged; no project-command `node` sees the console `require` mirror (ES modules read `typeof require` `'undefined'`, as Node). When the realm cannot be returned (an `-e`/`-p` binding made non-configurable, a `node` that makes `globalThis` non-extensible while the mirror is hidden) the command fails naming the binding and the Worker is replaced. ADR-0418 correction 2026-11-18. Was: the bindings stayed on `globalThis` for every later command. `tests/no-coi/no-coi-shared-realm.spec.ts` vs live Node.

- No-COI project commands end a `node` killed by a synchronous no-listener throw (entry, `-e`) as Node does (ADR-0445 correction 2026-11-18): the runtime fatal terminal a fatal rejection takes prints the error's name, message and stack with its user frame — an eval's `[eval]:N` source line and caret too — to the command's stderr even past a guest-patched `process.stderr.write` (was `node: <message>`); the status is the `'exit'` listeners' `exitCode ?? 1`, read before any later task (was 1); no timer of the process runs afterwards (was: they ran). An entry `exit()` also kills a 0 ms timer queued ahead of it (was: it ran). A declared gap behind such a throw is reported by name (`failed`, realm replaced) as behind a fatal rejection (was `exited` 1). What it does not reproduce: compat process.md "Fatal error stderr bytes".

- The rooted guest view (`ProjectTerminalFsSync`) forwards ADR-0365 head/chunk reads through its usual guest resolution, so dev-server-child relays stay linear for nested Workers (esbuild-wasm service).

- Supply owner-stable Stats metadata for virtual namespace directories, retaining guest-only error paths.

- No-COI install/open/snapshot no longer activate the generated esbuild client; builds use SW children.

## [Unreleased]

- Public frozen v5 dependency snapshots (`profile: 'frozen'`) omit replay archives, retain prepared payload and shared cache, and use existing validation/application; default replay unchanged (ADR-0547). COI first-materialization restore of frozen skips the replay-cache persistence step too. Named `compact` before release (never published); `'compact'` is an unknown profile.
- Terminal `npm install` prints a cold-cache substituted-pin refusal as the installer's own cause/exit text (`npm: EBROKENLOCK: …`), not `lockfile is broken (…); delete package-lock.json and retry`.
- Remove the stamp-miss dependency restore (`restore`/`transition`, `ensureProjectDependencies`, dev-boot clean predicate) and the dev-server child cfg `bakedNodeModulesUrl`/`bakedNodeModulesTemplateId` fields only it read: no production caller; the authority's `project-switch.resetPackages` route goes too (only `transition` sent it). Snapshot restore runs only as first materialization or explicit apply (ADR-0135 correction 2026-11-17).

- Verify a dependency snapshot's replay cache once per first-materialization restore and per no-COI `applySnapshot` (was twice; the no-COI path also projected twice). The removed pass is one base64 decode + SHA-512 of the 3.8 MB replay tarball: ~6.5 ms warm, 11–47 ms as a single cold call (Node 24.16, baked vite/vite8/typescript). Poisoned-cache fault tests now cover both paths.

- Remove the PTY `beforeRun` dependency gate: no production caller since PR #167; tests hold runs with a registered Shell command instead.

- Use Brotli quality 11 for smaller dependency snapshot downloads; document production CPU cost (ADR-0546).

- Add optional Brotli dependency snapshot production with lazy browser-compatible WASM, explicit contentEncoding, unchanged TAR identities and gzip default (ADR-0546).

- Reuse predicates accept the selected runtime tier; virtual-ancestor Stats keep metadata readable while directory listings reject mount collisions.

- Refresh snapshot receipts and install identities for facade declarations; replay bake retains all dependency pins and acquisition cache bytes.

- Print Eddy fallback reasons and learned-pin write failures in npm terminal stderr, including automatic project-open installs.

- Physical COI owner selects stock esbuild for install/snapshot/claims and Node bootstrap. No-COI retains its explicit legacy policy. Snapshot mismatch discriminators and restore failure phases remain stable across tier projection.

- Explicit snapshot runtime tier shares restore/application preflight; only generated facade/receipt changes, while COI install claims carry a distinct policy identity (ADR-0543).

- Propagate file stdout through Node/bin child bootstrap; preserve pipe/TTY selection (ADR-0544).

- Refresh install identity and baked snapshots for the tier-aware catalog; retain every committed dependency version.

- Node children select pull stdin; virtual guest ancestors carry VFS entry metadata for complete Node Stats (ADR-0540/0542).
- Asset/registry/owner resource fetches keep host semantics when Node guest Fetch classes are installed (ADR-0541).
- Keep ancestor Stats available across nested mount collisions; listing/child access still refuses loudly.
- Remove the unused no-COI adapter wrapper after upstream cutover; shared COI client retained.

- Compose separate no-COI child realms from the toolchain entry; retire invocation children at process completion (ADR-0539).

- A repeated `pty:open` of a live session keeps that session's login-`HOME` provenance; it is dropped when the session's close settles.

- The terminal state's login-`HOME` provenance is fixed at the session's open, so an `npm run` lifecycle shell no longer adds `HOME` to the snapshot (ADR-0531 §6).

- Owner VFS snapshot bridge channels open the native `BroadcastChannel` (ADR-0529).

- The install finalizer no longer prepares Vite (ADR-0533); installed Vite 7.3.6/8.0.16 chunks stay upstream bytes and a `/`-rooted project takes upstream Vite's own code paths there.

- `publicProjectRoot` Workbench option (ADR-0531, default `/home/project`): the guest sees the project there, `/` is a synthetic root of the mount ancestors, and `/tmp` + `/home/rifty` are project-owned private mounts (`<container>/guest/{tmp,home}`) persisted with the project, carried by Save and excluded from the tree, snapshots and archives; `/` remains selectable; a `/`-rooted project carrying its own `tmp`/`home` fails `EEXIST` instead of being shadowed.

- Node entry preparation and the no-COI toolchain worker no longer publish `__riftyTrackCliPromise`; installed Vite `cli.js` runs upstream bytes (ADR-0530). Baked snapshots re-baked: only `vite/dist/node/cli.js` and the install-artifact identity change.

- Kernel and no-COI toolchain workers install the host-async keepalive (ADR-0529) beside the fetch keepalive.

- Named npm installs refresh selected roots while retaining unrelated pins; skipped optional dependencies no longer fail save or shell continuation (ADR-0504).

- Missing-registry diagnostics follow the final executed command; recovered npm failures no longer relabel later errors or cancellation.

- Preserve optional declarations during npm save-dev; match native section inference, wildcard reuse and intersecting optional save ranges in shared shell installs.

- Preserve native npm bounded/partial/union save ranges using semver subset rules (ADR-0488).

- Run no-COI shell npm install through the existing installer/claim owner with Stop and readonly policy. Shared npm save logic matches resolved ranges/sections and preserves concurrent manifest edits; successful acquisition tests use real tarballs/Eddy (ADR-0487).

- No-COI snapshot apply reports fetched bytes, changed entries and native flush counts; discriminate snapshot mismatches and persistence failures (ADR-0486).
- Core project deletion/stage cleanup clears owned install claims through the existing managed-tree boundary; installed projects no longer fail deletion with EPERM.

- No-COI runBin ends its process like a project command (ADR-0445): after any terminal, natural exit included, none of the invocation's timers (an `'exit'` listener's, an unref'd one) runs and its process/stdio listeners are retired (was: an extra `L|timer-in-exit`, an unref'd interval kept ticking, and the next runBin ran the prior one's `'exit'`/`uncaughtException` listeners — status 5 for Node's 1). Both hosts share `openNoCoiInvocationScope`.
- No-COI project commands and runBin report Node's status when the process ends mid-loop (ADR-0445 note 2026-09-25): a throwing `uncaughtException` listener is 7 (was 0), an `exit(n)` in a handler or a timer ends the loop at once (was: later timers ran, a live interval hung until the 600 s cap), a no-listener rejection is `exited` 1 with the realm retained (was `failed`, Worker replaced); its timers are cleared, and a command whose terminal leaves another live handle (listening port, pending import/fetch) still replaces the realm. runBin ends with Node's natural `exit()` (`'exit'` once, a listener's `exitCode`/`exit(n)` sets the status; was `exitCode` read with no `'exit'`).
- Workbench close over an open companion session no longer depends on when its late `close-project` reaches the shutting-down owner: the owner answers its last closed token with that close's outcome (was `token is not active` → SIGTERM); a retired project transport cancels stranded PTY work with `ClosedHandleError` like its content/tools legs (was plain `owner died`).
- No-COI toolchain run-bin and project commands again throw/report a declared gap behind a fatal unhandled rejection by name (Vite 8 Rolldown's `toolchain.threaded-wasm`), not exit 1 / `process.exit(1)`; a guest-owned `exit()` keeps its status.
- The node-entry bootstrap reads node-entry v6 launches (ADR-0449): a `fork`/`Worker` child's `execArgv` preloads, conditions and `import.meta.resolve` parent apply through runtime-js before the entry; deploy matching Worker assets together (a v5 bundle rejects a v6 launch).
- A worker thread drains without a cap and then exits the Node way (ADR-0446 §5); every node-entry natural exit (worker thread, `node <file>`, eval, execSync child) calls the `process.exit` captured before user code, never a reassigned one (vitest's pool workers patch it).
- Node natural exit is `process.exit()` with no argument (ADR-0445): `'exit'` fires and `exitCode` sets the status on `node <file>`/`.bin`/spawn/fork/eval, and execSync children drain then exit the same way. `NodeLifecycleDeps.readExitCode` and `normalizeExitCode` are removed. No-COI project commands, toolchain run-bin and resident bins reset the reused process per invocation (unset `exitCode`, not exiting); no-COI project commands (and, since the entry above, run-bin) end with a natural `exit()` (one `'exit'`), while a resident bin runs until stopped and emits no natural `'exit'`.
- Feature-check `Atomics.waitAsync` inside both support probes; retain TypeError failure reporting when unavailable.

- Keep no-COI filesystem descriptor sorting compatible with Chrome 108 (ES2022).

- Remove `checkSandboxSupport` scratch storage even when the probe deadline expires while the Worker still holds its OPFS sync access handle; the lock is waited out inside the cleanup deadline, and a lock that outlives it reports `cleanup: incomplete` naming the native error instead of a failure the caller cannot act on (ADR-0439).
- Report an observed cleanup rejection ahead of deadline expiry, with each native name and message retained in the aggregate reason.
- Keep an observed `module-worker: passed` when the probe Worker fails later; the observations still pending in it report that failure as `incomplete`.

- Add checkSandboxSupport: bounded native COI/non-COI prerequisites, required probeBaseUrl, per-mode unmet/limitations check IDs, inert probe assets and explicit cleanup (ADR-0437, ADR-0438).

- Retire materialized dependency claims produced by the old npm tar-root layout; fresh installation restores declaration-file paths.


- Stabilize resident ownership fault fixtures against delayed host admission; retain native foreign-loader checks.


- Refresh dependency artifact identity for Vite root-URL preparation; root projects retain live React component updates (ADR-0433).
- Reject malformed persisted storage diagnoses under preferred too; pin all legacy-loss categories and document same-origin SDK namespace exclusion.

- Report excluded legacy/corrupt storage through persistent, non-retryable health; retain corruption diagnosis across first-proof crashes (ADR-0432).

- Use segmented OPFS storage and the v2 project namespace; per-file v1 projects are excluded and their native bytes retained (ADR-0425).

- Read project files/directories through targeted owner access; avoid full-tree byte copies on editor reads.

- Saved-toolchain and Node-entry adapter preparation carry the live cwd and event-loop refs (ADR-0421).

- Remove completed Node command process/stdio listeners before admitting the next command (ADR-0422).

- Compose no-COI project file/command policy on the permanent Worker VFS; reuse Shell and Node entry execution, retain handlers through Stop/drain/flush and reject background jobs.
- Keep no-COI launch byte-driven; use existing CLI promise tracking, consume reported invocation errors and atomically settle fatal resident starts (ADR-0423).

- Reuse program-entry adapter/CLI preparation in no-COI bin launches; explicit registry installs use the producer preparation recipe, preventing false successful Vite runs after missing adapter facts.

- Apply no-COI producer archives through shared validation/overlay/flush; saved opening derives real adapter facts and defers adapter failures to use without install proof.

- No-COI worker reports authoritative storage fallback; reuse VFS namespace validation (ADR-0419).

- Make deployment.wasm/sqlite optional; preserve absence through recursive workers, reject malformed supplied values, and skip the SQLite provider without a URL (ADR-0416).

- Prove npm fails when Scratch catalog dirty persistence hits quota or permission errors, retaining the prior catalog across reload; the regression kills swallowed reflection errors.

- Open saved projects and Node commands independently of install claims; retain snapshot transactions and bind runtime adapters only from usable existing provenance. Keep Scratch dirty classification in the companion (ADR-0414/0415).

- Expose real project-opening persistence operations through Workbench health and Playground preparing UI; scope counts to the existing open operation and clear them on settlement (ADR-0413).

- Publish prepared dependency snapshots; reject unprepared apply sources before effects while preserving legacy initial restore and literal saved-file conflicts. Preserve acquired-tree preload failures under preferred storage.

- Configure effective owner startup/storage-proof, project-file observation/durability and Playground request budgets through public deployment options; preserve omitted defaults, uniform catalog silence and applied/unknown settlement (ADR-0410).
- Reject invalid or overflowing deployment wait budgets before effects; bound at2,147,483,647ms and round positive fractions upward, including existing preview/silence settings.

- Add deployment.previewPrefix for scoped copied-SW HTTP/iframe/HMR routing, with immutable configuration proof and preserved default routes (ADR-0409).

- Retain unjournaled orphan Scratch bytes through the existing catalog transaction, open fresh Scratch, and expose non-consuming public list/export across persistent reopen (ADR-0407).
- Refuse directories at catalog/journal paths before recovery or cleanup; malformed storage cannot authorize fresh Scratch.

- Add optional literal `storage.namespace` to both entrypoints; paired OPFS preload/writes stay inside the selected directory, preserving default storage and the origin-wide lease (ADR-0402).

- Add snapshot-only acquisition without a registry URL/client or Eddy; required snapshots fail with public reasons, saved state keeps priority, and explicit npm calls retain local replay (ADR-0398).
- Produce ordinary npm Vite/Rollup locks through declared companion acquisition while preserving caller ordinary/companion source identities (ADR-0399).

- Preserve saved snapshot projects by default; explicit error/overwrite application runs on every request, retains untargeted files, and reports public conflict paths. Catalog transactions cover first admission, rollback and recovery (ADR-0394).

- Publish a complete `dist/assets` Worker/SW/WASM closure; hosts copy it and supply ordinary URLs without worker compilation, aliases or a QuickJS wrapper (ADR-0390).

- Public `produceDependencySnapshot` bakes caller-pinned npm v3 locks into tar.gz and returns snapshot/runtime identities; packed Node/Chromium restore proof covers real package execution (ADR-0387).

- Dependency snapshots support deterministic standard tar/gzip envelopes with disjoint payload/control paths, long UTF-8 names and empty directories; legacy v3 JSON/gzip remains readable (ADR-0386).
- Recovery snapshots borrow owner bytes until structured clone; protected guest reads still copy, avoiding an extra full-tree snapshot copy.
- No-COI read streams use the same guarded mirror as synchronous fs, so pending persistence cannot expose stale native bytes.

- Explicit no-COI install skips only fresh, nonempty, durable-equal package bytes and verified recursive directories; dirty paths retain healing.

- No-COI open activates saved adapters from stamp/lock authority; explicit install publishes durable claims through shared reserved-path guards.

- Reject no-COI install/build when OPFS reports unhealed persistence failures.

- Package preparation delegates to registry; ordinary `.vite` files survive snapshots/archives and generic diagnostics use Workbench provenance (ADR-0384).
- Foreground node file/eval commands keep one drain through listen/close; last close exits naturally after referenced work, preserving previews (ADR-0385).

- No-COI worker loads install/activation code on first install or restore; failed chunk fetch rejects that request while eval/fs remain usable.

- Preserve every source worker entry in bare-import consumer wrappers, beside published dist entries.

### Fixed

- Explicit snapshot application handles absent, malformed or directory `package.json` through ordinary file conflicts; stamp demotion retains only valid prior provenance.

- No-COI install snapshots reuse mirror bytes until outgoing structured clone instead of pre-copying the full tree.

### Added

- The generic no-COI Worker can start one caller-selected resident installed
  bin and serve its existing cross-realm HTTP/WebSocket preview bridge
  (ADR-0377).

### Changed

- The no-COI Worker installs exact manifests and runs admitted installed bins
  without Vite identity/version/path/lifecycle policy. Generic installed-tree
  finalization is isolated from the existing Vite project finalizer.

- Owner child launchers call `reservation.commit` /
  `abortBeforeSpawn` / `abortAfterChildSettlement` directly. The three
  `owner-child-admission` wrappers degenerated into pass-throughs once ADR-0371
  removed the capability-port lifecycle they owned; behavior is unchanged.

- **Activate esbuild from the admitted installed tree (ADR-0371).** Package
  admission projects the exact registry-twin path into existing Node/dev-server
  bootstrap metadata; each child verifies the 13,918,738-byte SHA-pinned member
  through its `FsSync` before compile. The owner CAS, asset server/client, and
  kernel capability-port wiring are deleted.

- **Supervised FS relays consume SyncRpc v5 binary requests (ADR-0366).** Node
  entries, dev-server children, and recursive relay peers receive the complete
  JSON + binary kernel sync API with no legacy fallback.

### Fixed

- Resident readiness now requires ADR-0378 loader-generation ownership of the
  requested port. Harmless unref cleanup no longer blocks build→dev, while
  stale timer, AbortSignal, MessageChannel, BroadcastChannel and Promise
  continuations cannot supply false readiness. ADR-0379 concentrates entry,
  ownership and live bind settlement behind one internal module; bind→close
  before settlement rejects.

- npm shell `EBROKENLOCK` stderr line surfaces the installer's message (which
  entries, which reason) instead of a `(unknown package)` placeholder; the
  `delete package-lock.json and retry` recovery hint stays.
- **Owner operation deadline measures durability-progress SILENCE, not total
  duration (#255, ADR-0360).** `OWNER_OPERATION_TIMEOUT_MS` was a hard 60 s
  module constant on an operation's total wall clock, so a first `openProject`
  restoring a 98 MB baked snapshot (~42 s of OPFS flush on warm hardware,
  minutes on slow) raced the budget and, on losing, called `failProtocol` —
  killing the transport for an environmental condition. Every arriving
  owner-level `workbench:durability-progress` frame (ADR-0359) now re-arms the
  deadline of ALL pending operations, so a slow-but-alive owner completes at
  any wall clock. No other traffic resets it: a chatty transport must not mask
  a wedged flush. Genuine silence keeps today's fatality — reject + kill, since
  only peer death settles an admitted mutation — and the timeout message now
  names the cause (`… timed out after Nms without owner durability progress`).

### Added

- **No-COI SDK toolchain Worker (ADR-0375).** One Worker owns runtime/VFS, real
  npm-client + installed registry-twin esbuild admission, installed `.bin`
  execution, loud overlap/death/clean-close settlement, and the generic
  shared-WASM boundary.

- **Owner-authoritative command completion and direct VFS entries (ADR-0362).**
  `ProjectTerminal.complete()` uses a bounded, correlated PTY request against
  the owning Shell's live cwd/VFS. Owner errors, close, timeout, and death
  reject without a stale result; malformed ranges cannot escape their original
  line/cursor request. The supervised entry adapter now marks only
  `node_modules/.bin` launchers as `bin:true`; ordinary explicit paths run as
  `bin:false`, while Vite/nodemon policy stays installed-bin-only.
- **`deployment.ownerOperationSilenceTimeoutMs` (#255, ADR-0360).** Host budget
  of owner progress silence on `WorkbenchOptions` (and therefore
  `PlaygroundWorkbenchOptions`), validated by the same positive-finite
  authority as `previewProbeTimeoutMs`; unset keeps the shipped 60 000 ms. The
  published-dist pnpm patch that raised the old constant to 300 s is no longer
  needed — the default handles the 42 s first open unconfigured.

### Fixed

- No-COI installed-bin failure projection never reads a forbidden ninth
  `cause` getter. A throwing getter within the eight-link walk is read once and
  absorbed, preserving the honest outer error.

- `@emnapi/core@1.10.0` installs receive the exact upstream child-thread
  orphaned-reference cleanup backport before stamp promotion. A Vite 8
  unresolved import now returns Vite's normal non-zero build error instead of
  crashing a Rolldown pthread and stranding the command; nested copies and
  baked-snapshot restores use the same version-gated transform.

- **First-open materialization drain now emits `durability-progress` (#256,
  epic project-open-drain-latency final slice; ADR-0359 corrected
  2026-08-16).** Progress rides a new owner-LEVEL `workbench:durability-
  progress` control message on the existing owner→page ipc — durability is
  owner-scoped and the first-open promote proof-flush completes before any
  project runtime exists, so the slice-3 per-project vfs frame hop (late-
  bound emit slot, token-gated republish) was mute for the epic's central
  case and is removed; one channel now carries ALL drains. Coalescing,
  counts honesty, reach, and the `WorkbenchOwnerHealthEvent` surface are
  unchanged.

### Added

- **Durability-drain progress on the owner port (#256, epic
  project-open-drain-latency slice 3, ADR-0359).** New
  `{ kind: 'durability-progress', persisted, total }` member of
  `WorkbenchOwnerHealthEvent`: REAL drain-owner counts, arrival doubles as
  the heartbeat, terminal `persisted === total` only for a clean drain.
  Worker forwards coalesced `rifty:owner-vfs-durability-progress` frames
  (O(progress): first + terminal + at most one per 200 ms) over the active
  project's vfs channel; the page republishes them token-gated in frame
  order. BREAKING (accepted loud migration, ADR-0359): embedders with
  exhaustive switches over health-event kinds must handle or default-case
  the new kind.

### Changed

- **Trusted install-stamp writes carry an explicit full fence (#256,
  ADR-0358).** `promote()` awaits the drain's real-settle fence immediately
  before publishing a trusted stamp — under the parallel OPFS drain a
  trusted stamp still implies every earlier-enqueued persist settled
  (FIFO admission no longer provides this implicitly); pending/demote
  writes are unfenced (one fence per transition).

- **Snapshot-restore mkdir dedup (#256, epic project-open-drain-latency
  slice 1).** `prepareWorkspaceArchiveImport().apply()` issues one `mkdirSync`
  per distinct file dirname instead of one before every write — on OpfsFsSync
  every call is an async persist op, so a big-tree restore drained ~2 FIFO
  ops/file. Same-pass first-seen dedup: duplicate mkdir calls
  disappear by design; surviving-op order, interleaving, partial-failure
  prefixes, and error identity are byte-identical to before (trace-pinned); ledger heal-on-retry, prepared re-apply, foreign-rm honesty, and
  mid-drain realm-death recovery are fault-pinned over real OpfsVfs/OPFS.
  Real-browser acceptance: 3002-file restore enqueues exactly 602 mkdir
  persists (was 3003).

### Fixed

- Starter Git baselines again use Git's ignore pruning, exclude every nested
  `node_modules` tree, and rebuild an interrupted unborn index before staging.
  Ref and object read failures now propagate before baseline mutation instead
  of masquerading as Git absence and risking replacement history; the
  guarantee lives in the `@riftydev/git` facade (ADR-0357), so the local
  Starter read-latch and preflight object reads are gone.

- Preview readiness starts its bounded service-worker and routed-HTTP proof
  only after the exact project run advertises a candidate, so cold dependency
  acquisition cannot falsely fail while its live dev server is still starting.
- Kernel Worker hosts install the sealed entry in their initial static module
  graph, so its listener admits the one-shot `init` before QuickJS preload; the
  workspace source entry is explicitly retained through tree-shaking (ADR-0352).
- Kernel workers register runtime-js's pre-entry hook directly, preserving its
  selected readiness while installing the init listener synchronously (ADR-0351).
- Dependency snapshot v3 now carries the exact integrity-pinned cache closure
  required by registry-backed shadow replay, verifies it before mutation, and
  merges it before publishing the restored lockfile. The first explicit install
  after instant Vite 8 restore no longer fails `EBROKENLOCK` (ADR-0346).

### Added

- Playground definitions now admit exact `npm-dev-server` projects whose
  manifest-owned `dev` script runs through the generic installed-bin and
  PTY-correlated preview path, without a declared entry path or port (ADR-0349).

- The terminal `node` command now admits Node 24-compatible CommonJS
  `-e`/`--eval`, `-p`/`--print`, and explicit `--input-type=commonjs`
  invocations through the same supervised physical child, VFS, preview, signal,
  and exit lifecycle as `node <file>`. An empty first token after `--` remains
  eval argv; accepted ESM, TypeScript, preload, and print-to-program contexts
  fail in their named gaps.

- **Installed nodemon owns curated Node-server development (ADR-0327).** Exact
  script bytes select direct-entry or installed-bin execution; recursive apps
  reuse PTY/preview ownership and the owner-root finite `ps` surface.

- Initial sealed Workbench root, Playground companion, and five explicit worker
  deployment entries (ADR-0263, ADR-0282).

- Dispatch admitted runtime bindings by recipe `adapterId` before guest entry.
  Direct CJS/ESM esbuild and Vite 7 consume the same installed registry twin;
  Vite 8 keeps an empty plan, and the `esbuild` bin fails loudly as
  `NotImplementedError('esbuild.cli')` (ADR-0308/0311/0371). Runtime binding
  rows ride existing entry bootstrap metadata; process-visible IPC is unchanged.

### Changed

- Regenerated install-artifact identity now binds esbuild's static CommonJS
  named-export recipe, invalidating stale install stamps and baked snapshots
  before reuse.

- Remove unreachable page-side bin execution and PTY routing classifiers; the
  owner child executor and sealed Workbench protocol remain the runtime owners.

- Package-owner install and replay now prove the zero-runtime-asset Sass recipe
  through the same FIFO, lock, provenance, and durable tree owner as existing
  catalog substitutions.
- Package-owner installs now commit and replay protocol-v2 shadow facts while
  retaining the same-project FIFO through materialization and lock publication.

- Exact Vite 8.0.16 definitions serialize the visible npm-standard proven
  Rolldown WASI runtime override before project identity; an explicit caller
  value wins and every other Vite version remains unchanged (ADR-0336).
- Derive default and runtime direct-Node commands from one canonical formatter.

- Regenerated install-artifact identity now binds the schema-2 builtin shadow
  catalog, invalidating stale worker install stamps after the policy authority
  change (ADR-0328).
- Removed dead zero-caller surface: `installStampAuthorityFor` + its
  `ownerAuthorities` registry and the two unused owner-VFS terminal equality
  helpers; module-surface tests pin their absence.

- Remove the public host-supplied esbuild WASM deployment URL. Worker and
  sqlite deployment assets remain host-resolved; esbuild is now registry-owned
  with no host fallback (ADR-0311).

### Fixed

- Foreground stdout and stderr now decode UTF-8 incrementally per stream and
  flush decoder tails before exit or peer-failure settlement in byte-admission
  order, preserving split code points and exact stream identity.

- `ProjectTerminalRun` now exposes the owner-authored shell status beside its
  exact physical exit, preserving Ctrl-C status `130` without reconstructing it
  from `SIGTERM` (ADR-0341).

- Preserve an exact trusted dependency tree across Scratch-to-project Save:
  the existing package FIFO copies claim-free bytes, then mints target-root
  trust before the durable catalog pointer commits (ADR-0329).
- Node-entry bundles now adopt the kernel-installed process once before guest
  import, preserving recursive PID authority in production builds (ADR-0334).

- Recursive owner `execSync` now captures the kernel handle's semantic
  stdout/stderr streams instead of replacing its raw `MessagePort` handlers,
  preserving terminal drain accounting and finite Chromium completion.

- Preview routes now consume PID-scoped private listening control and retain
  newer live ownership when stale or never-listening child teardown arrives.

- Preserve `ShellCommandLifecycleError` through project-path redaction,
  including inside `AggregateError`, so nodemon Worker peer death stays a PTY
  lifecycle error instead of a fabricated command exit.

- Physical child/owner peer death now settles recursive execution, TypeScript
  requests, owner lifetime, and direct-server preview teardown without hangs.

- Preserve the live `package.json` during deferred first install, and fold its
  exact generated lockfile into the untouched Starter root under the
  package/SCM FIFO. Staged or explicit user dependency changes stay visible.

- Abort a terminal install waiter immediately when its lifecycle closes behind
  the package FIFO head, while retaining its cancelled admission until that
  FIFO position so quiescence and stamp ownership stay exact.

- Preserve the exact owner outcome of file mutations admitted before project
  close; close drains those commits while fencing future and unhanded work
  (ADR-0319).

- Extend the generic runtime-adapter boundary to every owner admission/asset/
  controller module and move the concrete runtime projection into its existing
  owner-protocol seam.

- Keep the already-published live package tree available to Node after a
  manifest-only edit while demoting its durable install claim; real tree
  mutations still revoke admission, and empty trees are re-attested.

- Register installed `vite preview` listeners as the production-preview source
  from owner-trusted CLI mode, with launch-scoped teardown that cannot clear a
  newer preview.

- Match npm 11 non-workspace prefix discovery for typed
  `package.json`/`node_modules` markers and stat misses; selected or ancestor
  workspace roots now throw before package or lifecycle mutation instead of
  conflating npm's root lock/tree prefix with its selected member target.

- Admit Node children across exact package-tree ancestry: deferred plans
  replace stale facts only after exact empty proof, byte-exact install
  rollbacks recover, every child ingress reserves its concrete entry, nested
  roots retain ancestor runtime bindings, structural tree replacements stay
  fenced without serializing exact sibling work, and partial/torn trees stay
  blocked.

- Abort an active npm acquisition from the owning terminal/project lifecycle;
  package admission remains held until the cancelled install actually settles.

- Keep live-owner Project VFS snapshot and atomic reads pending until the exact
  reply; only failed admission or confirmed owner death settles them.

- Fence Vite run retirement on the shared preview-route revocation proof, while
  reporting one causal close failure once.

- Keep recursive `execSync` and `worker_threads` launches in the active
  project's public filesystem namespace across owner and dev-server realms
  without exposing its physical root.
