# Install scripts of 55 cases: Node vs rifty

Measured 2026-12-23 (Node side: npm 11.21.3); acceptance list for
`npm-client/postinstall-scripts`, whichever program ends up running the scripts.

How: `npm install --ignore-scripts <case>` in a fresh project, then `npm run <script>`
in the package (or the project for `root …`), comparing the exit code and every file
the script wrote. Node 24.16.0 on Linux x64 vs the Workbench terminal (COI) with the
live registry. Cases and the Node side: `install-script-cases.mjs`.

37 of 55 answer as Node. Of the 18 others: 10 need a native binary, 2 fail in
`npm install` before scripts, 4 are rifty gaps, 2 (husky, `.git`) are not compared. A cell is the exit code and
the number of files written.

| Case | Script | Node | rifty | Same | Why |
|---|---|---|---|---|---|
| `core-js@3` | postinstall | 0 | 0 | ✅ |  |
| `core-js@2` | postinstall | 0 | 0 | ✅ |  |
| `core-js-pure@3` | postinstall | 0 | 0 | ✅ |  |
| `protobufjs@7` | postinstall | 0 | 0 | ✅ |  |
| `protobufjs@6` | postinstall | 0 | 0 | ✅ |  |
| `@apollo/protobufjs@1` | postinstall | 0 | 0 | ✅ |  |
| `@nestjs/core@10` | postinstall | 0 | 0 | ✅ |  |
| `msw@1` | postinstall | 0 | 0 | ✅ |  |
| `msw@2` | postinstall | 0 | 0 | ✅ |  |
| `@firebase/util@1` | postinstall | 0, 2 files | 0, 2 files | ✅ |  |
| `preact@8` | postinstall | 0 | 0 | ✅ |  |
| `vue-demi@0.14` | postinstall | 0 | 0 | ✅ |  |
| `@scarf/scarf@1` | postinstall | 0 | 0 | ✅ |  |
| `es5-ext@0.10` | postinstall | 0 | 0 | ✅ |  |
| `ejs@2` | postinstall | 0 | 0 | ✅ |  |
| `bootstrap-vue@2` | postinstall | 0 | 0 | ✅ |  |
| `highlight.js@9` | postinstall | 0 | 0 | ✅ |  |
| `simple-git-hooks@2` | postinstall | 0 | 0 | ✅ |  |
| `swiper@6` | postinstall | 0 | 0 | ✅ |  |
| `nx@20` | postinstall | 0 | install 1 | ❌ | `npm install` fails before scripts, #1045 |
| `@swc/core@1` | postinstall | 0 | 0 | ✅ |  |
| `@biomejs/biome@1` | postinstall | 0 | 0 | ✅ |  |
| `aws-sdk@2` | postinstall | 0 | 0 | ✅ |  |
| `svelte-preprocess@6` | postinstall | 0 | 0 | ✅ |  |
| `inferno@8` | postinstall | 0 | 0 | ✅ |  |
| `tesseract.js@5` | postinstall | 0 | 0 | ✅ |  |
| `lefthook@2` | postinstall | 0 | 0 | ✅ |  |
| `gatsby-telemetry@4` | postinstall | 1 | 1 | ✅ | the published version has no such script |
| `@prisma/engines@6` | postinstall | 0, 2 files | 0 | ❌ | native: the engines' host, binaries.prisma.sh, sends no CORS header. Measured at `f10d1a644` |
| `esbuild@0.25` | postinstall | 0, 1 file | 1 | ❌ | native; `npm install` replaces the package, its script does not run |
| `husky@4` | install, postinstall | 0; 0 | 0; 0 | ✅ |  |
| `sharp@0.33` | install | 0 | 0 | ✅ |  |
| `@parcel/watcher@2.6.0` | install | 0 | 0 | ✅ |  |
| `@parcel/watcher@2.5.1` | install | 0 | 0 | ✅ |  |
| `bufferutil@4` | install | 0 | 1 | ❌ | native: no prebuild for this platform, no `node-gyp` |
| `utf-8-validate@6` | install | 0 | 1 | ❌ | native: no prebuild for this platform, no `node-gyp` |
| `msgpackr-extract@3` | install | 0 | 1 | ❌ | native, optional: no prebuild for this platform, no `node-gyp` |
| `lmdb@3` | install | 0 | 1 | ❌ | native: no prebuild for this platform, no `node-gyp` |
| `better-sqlite3@12` | install | 0, 1 file | 127 | ❌ | native: the download from github.com is refused (CORS), then no `node-gyp` |
| `sqlite3@5` | install | 0, 1 file | 7 | ❌ | native: same download, then `node-gyp@8` meets the missing `util._extend` (`runtime-js/util-surface-completions`) |
| `bcrypt@5` | install | 0, 1 file | 1 | ❌ | native; `npm install` replaces the package, its script does not run |
| `ssh2@1` | install | 0, 10 files | 1 | ❌ | `runtime-js/process-versions-dependency-keys` |
| `cpu-features@0.0.10` | install | 0, 43 files | 1, 1 file | ❌ | native: no compiler |
| `pre-commit@1` | install | 0 | 0 | ✅ |  |
| `yorkie@2` | install | 0 | 0 | ✅ |  |
| `secp256k1@5` | install | 0 | 0 | ✅ |  |
| `keccak@3` | install | 0 | 0 | ✅ |  |
| `yarn@1` | preinstall | 0 | 1 | ❌ | `(…)` in the shell, #1064 |
| `prisma@6` | preinstall | 0 | 0 | ✅ |  |
| `prisma@7` | preinstall | 0 | install 1 | ❌ | `npm install` fails before scripts, #1045 |
| `prisma generate` | postinstall | 0, 11 files | 0, 9 files | ❌ | `prisma -v` failed then (`process.binding`), so the script skipped `generate`. Run by hand without `INIT_CWD`, so Node found no schema either |
| `root prepare: husky@9, no .git` | prepare | 0 | 1 | ❌ | cause not recorded: without `.git` husky 9 returns before `spawnSync` (`index.js:11`) |
| `root prepare: husky@9, .git` | prepare | 0, 17 files | not re-measured | — | on the old hand-made `.git`: 1, `spawnSync('git')`: a shell command, not a program file |
| `root prepare: husky install@8, .git` | prepare | 0, 2 files | not re-measured | — | same |
| `root postinstall: patch-package` | postinstall | 0, 1 file | 0, 1 file | ✅ |  |

The `root prepare: husky` rows' rifty side is from before the synchronous launch (ADR-0595 §6). The two `.git`
rows then had a hand-made `.git` (HEAD + config), which git 2.53 takes for no repository: Node exited 0 with no
hook installed. Their Node side is from 2026-12-31 after `git init` (`core.hooksPath` = `.husky/_`, `.husky`).
husky 9.1.7 in a real repository with COI: `core.hooksPath` set and its hook refusing a commit,
`tests/browser-unit/child-sync-commands.spec.ts` (`git, npm, husky and shelljs …`).

Not covered: order across packages, `INIT_CWD`, `npm_*`, removal of a failed
optional package. `npm run` by hand sets less than `npm install` does.

## The original npm runs them itself

Same date, npm 11.21.3 from the npm image in the Workbench terminal (COI):
`npm install --foreground-scripts`, compared with the same npm on Node.

| Project | Node | rifty | |
|---|---|---|---|
| `core-js@3` | 0 | 0 | same output, same `core-js` files |
| `protobufjs@7` | 0 | 0 | same output, same `protobufjs` files |
| root `postinstall: patch-package` | 0 | 0 | same output, `ms` patched identically |
| root `prepare: husky`, husky@9 | 0 | 1 | `spawnSync('git')`, before ADR-0595 §6, not re-measured. Its `.git` is not recorded: Node's 0 need not mean hooks installed |
| `prisma@6` + `@prisma/client@6` | 0 | 0 | at `f10d1a644`: installs, but without the generated client (`prisma` stops on `process.binding`) and without the native engines (CORS) |
| `bufferutil@4` | 0 | 1 | native. npm puts its own `node-gyp` wrapper in PATH, an sh script that calls `node`: ran into the shell's old sh-file limit, lifted since (ADR-0618, 2026-12-24) |

A failed script ends as in npm: `npm error code 1`, `path`, `command failed`,
the tree rolled back.
