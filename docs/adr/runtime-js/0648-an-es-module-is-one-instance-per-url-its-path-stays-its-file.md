# ADR 0648: An ES module is one instance per URL; its path stays its file

Status: Accepted
Date: 2026-12-23

> TL;DR: the ES module registry and graphs know a module by its path plus the query and hash it was imported
> with; everything about the file (source, transform, `import.meta.filename`, CommonJS) goes by the path alone.

## Context

`import(url + '?t=' + Date.now())` is how programs reload a changed module (Vite's native config loader,
Tailwind 4, Eleventy). The registry was keyed by path, so the second import silently gave the first instance.
Node keys its load cache by URL and CommonJS by filename.

## Decision

1. `ResolvedModule.id` stays the path. `suffix` is the URL's query and hash, absent for none; `moduleKey` joins
   them with `\0` (a file name may hold `?`). A module without a suffix has its path as key: no new string or
   record on an ordinary start.
2. Keyed by `moduleKey`: the registry's ES module records, a graph's jobs, refused `require()`s, and a non-ESM
   file's namespace (Node gives one per URL over the one CommonJS run; JSON gets a value per URL).
   Keyed by path: `require.cache`, the parse cache, the session's transform store (ADR-0631), stripped types.
3. A specifier is a URL only for `import` and for the target of a package's `exports`/`imports`
   (`import-url.ts`): percent-decoded, query and hash split off. `require` and entry paths name files as written.
4. `loader.invalidate(path)` drops the instances of all its URLs.

Rejected: the URL as `id` — about 150 uses read it as a file path.

## Consequences

- Each `?t=` stays in memory until the process ends, as in Node; nothing evicts it.
- Stack frames still name the path, without the query (compat modules.md "ESM stack positions").
