# ADR 0687: The CommonJS lexer is cjs-module-lexer's JS text, held to its wasm

Status: Accepted
Date: 2026-12-26

> TL;DR: the names an ES module can import from a CommonJS file are read by cjs-module-lexer's
> `lexer.js`, generated into runtime-js with five edits that give its wasm's answers, instead of by the
> wasm inlined as base64. −4.5 KB gzip in the start set, no wasm in a realm's start.

## Context

`import … from 'cjs-module-lexer'` resolves to `dist/lexer.mjs`: 22 167 bytes of wasm as base64, compiled
at load in every realm (the page's too: Chromium 108 refuses that size on a main thread). Node runs
that wasm, so its answer is the truth. The package also ships the lexer as JS, for its `require`
condition; the answers of the two differ.

The start set had 6 KB of its 619 KB gzip cap left. The lexer runs for every CommonJS file, so a
file read on first use (ADR-0640) would save nothing.

## Decision

1. `tools/publishing/generate-cjs-lexer.mjs` writes `module-loader/cjs-lexer/generated/cjs-lexer.js` from the pinned
   package's `lexer.js` (version, SHA-256), an edit at an exact anchor per difference: a closing brace too
   many ends the text with the names so far; an open brace or template at its end is no error; a
   name that starts with an escape is read as written; one with an escape further on is not;
   `require('')` is no reexport. An error's text and position still differ; the loader reads neither.
2. The package becomes a devDependency: the source of the text and the test's oracle.
   `cjs-static-exports.test.ts` holds both lexers to one answer.
3. An asset that inlines the wasm fails `check:esbuild-legacy-retirement`: ADR-0391's exemption is gone.

One difference stays: past the few thousand open brackets its stack holds, the wasm writes over its own memory and gives no names,
or a part of them, by chance. The JS answers right.

Rejected: the wasm as latin1 text instead of base64 (−1.7 KB); an alias to `lexer.js` in each bundler's
configuration (an embedder's bundler has none).

The WebSocket bridge's page script (`net/src/ws/browser-client-script.ts`) ships minified by the same
need (−1.8 KB): a build plugin, `tools/publishing/minify-page-script.mjs`, so its source stays readable.

## Measured

Same answers: this repository's sources and tests (6 684 files, 89 MB), everything it installs (27 805 files,
396 MB), 2 426 files of 13 more packages, single files up to 219 M characters, 500 000 mutations of real
CommonJS (≈120 000 of them valid programs: no difference; the rest: 120, all in texts no engine compiles).

Time, linux x64, machine under load (~50 on 32 CPUs), wasm → JS:

| what the lexer takes | wasm | JS |
|---|---|---|
| a Vite 7 `dev` start in Chromium, 5 files, 91 KB, its compile included; median of 12 | 3.4 ms | 8.2 ms |
| a Nest 11 start in Chromium, one file of 394 characters; median of 12 | 1.1 ms | 0.7 ms |
| `typescript.js`, 9 MB, first pass of a fresh Node process; median of 15 | 77 ms | 114 ms |

Vite's start is 700–900 ms. Whole starts (36 each, pages in turn) do not resolve the change: pages with one lexer
differ up to twofold under that load.

## Consequences

- A lexer upgrade is a new pin: the generator stops on other bytes or a lost anchor.
- `@riftydev/sdk`'s import compiles no wasm: Chromium 108 imports it, boots and installs (compat `browsers.md`).
