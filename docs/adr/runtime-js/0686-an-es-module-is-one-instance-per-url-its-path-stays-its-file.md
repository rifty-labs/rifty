# ADR 0686: An ES module is one instance per URL; its path stays its file

Status: Accepted
Date: 2026-12

> TL;DR: the ES module registry and graphs know a module by its path plus the query and hash it was imported with; everything about the file (source, transform, `import.meta.filename`, `require.cache`) goes by the path alone.

## Context

`import(url + '?t=' + Date.now())` is how programs reload a changed module (Vite's native config loader and `postcss.config.mjs`, Tailwind 4, Eleventy). The registry was keyed by path: the second import silently gave the first instance, and a relative `./m.mjs?a` was not found. Node keys its load cache by URL and CommonJS by filename. Under `registerHooks` rifty did so already (ADR-0652 §4).

## Decision

1. `ResolvedModule.id` stays the path. `suffix` is the URL's query and hash, absent for none; `moduleKey` joins them with `\0` (a file name may hold `?`). A module without a suffix has its path as key: no new string or record on an ordinary start.
2. Keyed by `moduleKey`: ES module records and jobs, refused `require()`s, the namespace of a CommonJS or JSON file (one per URL over the one CommonJS run; a JSON value per URL). Keyed by path: `require.cache`, the parse and transform caches (both check the text).
3. A relative, absolute or `file:` specifier of an `import` is a URL (`import-url.ts`): percent-decoded, query and hash split off before the resolver looks for a path. One without `?`, `#`, `%`, `\` is a path as before. The resolver does it with hooks and without. Behind a package's name and in its `exports` these stay file name characters, so not found: about 500 bytes gzip more, for no known program. `require` and the process's entry name files as written; a host that starts an entry imports it from itself.
4. What a URL has loaded is its module whatever the file holds since, another format included; a CommonJS module keeps the export names of the run in `require.cache`. The ES module and the CommonJS run of one path have a record each; so has an ES module that `require` loaded, as in Node: its extension's handler makes the CommonJS one, which `require.cache` holds.
5. `loader.invalidate(path)` drops the instances of all its URLs.

Rejected: the URL as `id`. About 150 uses read it as a file path.

## Consequences

- Each `?t=` stays in memory until the process ends, as in Node; only `loader.invalidate(path)` frees them. After 1000 imports of a small module all 1000 live in both, 10.4 KB of heap each here, 5.0 KB in Node 24.16.0 (2026-12-27).
- `import './a#b.mjs'` and `'./q?x.mjs'` no longer open files so named: write `%23`, `%3F`, `%25`, as in Node.
