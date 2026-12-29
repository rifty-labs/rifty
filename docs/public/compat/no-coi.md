# Without cross-origin isolation: read before you install

A page whose host sends no `Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` headers runs projects in
the no-COI toolchain. Most of Node is there. One thing is not: **memory shared between threads**. The browser moves
no `SharedArrayBuffer` and no shared `WebAssembly.Memory` from one Worker to another on such a page, so rifty cannot
supply it. A tool built on it is a ceiling here: it is refused by name, and runs where the page is isolated.

Installed and run in Chromium 148 against Node 24.16.0, 2026-12-29. A version not named was not tried.

## Will not run

| Tool | What it needs | What you see | What to take instead |
|---|---|---|---|
| Vite 8, and what requires it at its latest: Astro 7, SvelteKit 3, SolidStart 2, `@vitejs/plugin-react` 6; Vitest on Vite 8 | rolldown: threaded WebAssembly | `npm install` warns `rolldown will not run on this page`; a command that loads it ends with code 1 and `worker_threads.Worker.shared-memory` | the same tool on Vite 5, 6 or 7, below |
| Nuxt 4.4 and 4.7 | rolldown, whichever Vite the project has | the same warning, and `npm install` itself ends with code 1: its `nuxt prepare` loads rolldown | an isolated page |
| Tailwind CSS 4 (`@tailwindcss/vite`) | `@tailwindcss/oxide`: threaded WebAssembly | installs; the build, and a dev server at its first request, end the command as `failed`, naming `worker_threads.Worker.shared-memory` | an isolated page |
| VitePress 1 | waits for a thread's answer in `Atomics.wait` | installs; ends with `worker_threads.Worker.workerData.port` | an isolated page |
| `pino` with `transport`, `piscina` | shared counters and buffers, a port for each thread | `worker_threads.Worker.shared-memory`, `worker_threads.Worker.postMessage.port` | `pino` to a stream; no pool of threads |
| Angular 22: `ng build`, `ng serve`, `ng test` | `piscina`, above | `ng new` and `ng generate` run; the three end by `worker_threads.Worker.postMessage.port` | an isolated page |
| Vitest 3 with `--pool=threads` | `tinypool`: it shares memory with its threads from their first message; Vitest 4 and 5 start theirs with messages alone | ends with code 1 and `worker_threads.Worker.postMessage.port` | its default pool, `forks`: as in Node on Vite 7; or Vitest 4, 5 |
| Next 15 without its WebAssembly compiler in the project | a synchronous child process of the main program | `child_process.execSync` | the row below |

## Runs

| Tool | Tried | Notes |
|---|---|---|
| Vite with React and Vue | 5.4.21, 6.4.1, 7.3.8 | install, build, dev with hot updates, preview |
| Astro 6 | 6.4.8 | build, dev, preview |
| SvelteKit 2 | 2.70.4, `vite-plugin-svelte` 6.2.4, Vite 7 | dev, `svelte-check`; the build is byte for byte Node's |
| React Router 7, TanStack Router, Vue Router | on Vite 7, without Tailwind | dev; React Router builds and serves |
| Next 15 and 16 | 15.5.31; 16.5.3 with `--webpack` | needs `@next/swc-wasm-nodejs` of the same version in the project and `NEXT_TEST_WASM_DIR=node_modules/@next/swc-wasm-nodejs`; dev, build, start. In 2 of 7 runs of `next dev` 16 an edit did not reach the open page within 25 s, cause unknown |
| Vitest 4 and 5; 2 and 3 with their pool `forks` | on Vite 7; Vitest 2 on its Vite 5 | pools `forks` and, from 4, `threads` ([vitest.md](./vitest.md)) |
| Jest 29 and 30 | 29.7.0, 30.5.2, `ts-jest`, jsdom, happy-dom | in band, in processes, `--workerThreads` |
| webpack 5 | 5.114 | minified in one thread: one CPU is reported |
| `@rollup/plugin-terser` | 1.1.0 | the build is byte for byte Node's |

## Slower than you may expect

A child process or a thread reads the project's files from the main one. In a private window the browser keeps the
fast way for that in memory only and it gains nothing (ADR-0737): the same SvelteKit build took 16 s in an ordinary
window and 41 s in a private one (one run each, a busy machine, a timing probe in both).

By API: [process.md](./process.md), rows «no-COI».
