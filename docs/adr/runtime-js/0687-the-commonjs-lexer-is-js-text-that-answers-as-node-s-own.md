# ADR 0687: The CommonJS lexer is JS text that answers as Node's own

Status: Accepted
Date: 2026-12-26

> TL;DR: the names an ES module can import from a CommonJS file are read by cjs-module-lexer's `lexer.js`,
> generated into runtime-js with edits that give the answers of the lexer inside Node 24.16.0, instead of
> by the package's wasm inlined as base64. Smaller start set, no wasm in a realm's start, Node's names.

## Context

`import … from 'cjs-module-lexer'` resolves to `dist/lexer.mjs`: 22 167 bytes of wasm as base64, compiled
at load in every realm (the page's too: Chromium 108 refuses that size on a main thread). The start set had
6 KB of its 619 KB gzip cap left. The lexer runs in every start whose main file is CommonJS, so a file
read on first use (ADR-0640) would save nothing.

Node 24.16.0 does not run that wasm. `internalBinding('cjs_lexer')` is merve 1.2.2 (`process.versions.merve`,
Node's `deps/merve`, MIT), a C++ port of the same lexer with rules of its own. The wasm, the package's
`lexer.js` and Node give three different answers; rifty had the wasm's.

## Decision

1. The oracle is the running Node's lexer, never the package's wasm.
2. `tools/publishing/generate-cjs-lexer.mjs` writes `module-loader/cjs-lexer/generated/cjs-lexer.js` from the
   pinned package's `lexer.js` (version, SHA-256), an edit at an exact anchor per rule, each named there. What
   a program sees of them:
   - a keyword is a whole word: `getExif() / 2` divides (the text took it for `if (…) /…/` and could lose
     every name of the file);
   - `module.exports = { a: require('./a') }` also gives the names of `./a`, and ends there;
   - Babel's `export *` follows the first binding of a name;
   - a getter the lexer cannot follow takes no name away from another assignment;
   - every character past ASCII belongs to an identifier, so acorn's identifier tables are gone.
3. The loader follows Node's `cjsPreparseModuleExports` and `createCJSModuleWrap`:
   - names are read before the file runs, in a static graph in source order before it links, and stay with
     the module until the program deletes it from `require.cache`;
   - they are kept before the re-exports are read, so in a cycle the file read last has those found so far;
   - a re-export that does not resolve, or whose suffix has a `require.extensions` handler of its own, is
     skipped; a load that fails (a hook's, a gap of rifty's) fails the import;
   - ES module text gives no name (`module-loader.cjs-static-named-exports` is gone; a missing name is Node's
     `SyntaxError`); a name takes an own property of the exports alone.

   The second lexer pass over acorn's tokens (ADR-0348) is gone: Node's rule for getters made it unnecessary.
4. The package becomes a devDependency: the source of the text.
5. An asset that inlines the wasm fails `check:esbuild-legacy-retirement`: ADR-0391's exemption is gone.

Differences left: Node's lexer keeps 2 048 open brackets and writes over its own memory past them (at 6 000
the process crashes), and crashes on a `/` right after a `require('./a')` or `Object.defineProperty(exports, …)`
it has read, when no bracket opened before (`exports.half = require('./size') / 2`). The JS answers both. A
text no engine compiles may lose a name or get one on a malformed `\x`, `\u` or `\u{…}` escape. The loader
hands the lexer a text without its hashbang line, so a regular expression first after it is read as one.

Rejected: the wasm as latin1 text instead of base64 (−1.7 KB); an alias to `lexer.js` in each bundler's
configuration (an embedder's bundler has none); merve compiled to wasm (what this removes).

The WebSocket bridge's page script (`net/src/ws/browser-client-script.ts`) ships minified by the same
need (−1.8 KB): a build plugin, `tools/publishing/minify-page-script.mjs`, so its source stays readable.

## Measured

Against Node 24.16.0's lexer by its answer, no file run (2026-12-27):

| corpus | texts | differ |
|---|---|---|
| everything the repository installs | 27 778, 5 463 with names | 0 (wasm: 22) |
| the repository's own sources and tests | 7 371 | 0 (wasm: 5) |
| generated: words that end as a keyword × brackets × division or regular expression × start of the text, re-exports, literals, getters, escapes | 1 620 000, 798 000 of them valid | 0 |
| real CommonJS files with statements and tokens put in or taken out | 120 000, 59 000 of them valid | 0 on a valid text; 6 on others |
| every Unicode character in five places | 5 560 320 | 0 on a valid text |

On the same generated texts the wasm differs from Node on 14 % of the valid ones.

Time for `typescript.js` (9 MB), first pass of a fresh Node process, machine under load (~30 on 32 CPUs),
median of 15: wasm 76 ms, JS 103 ms, Node's own 31 ms.

## Consequences

- A lexer upgrade is a new pin: the generator stops on other bytes or a lost anchor. A Node upgrade that
  changes the answers fails `cjs-static-exports.test.ts`.
- `@riftydev/sdk`'s import compiles no wasm: Chromium 108 imports it, boots and installs (compat `browsers.md`).
