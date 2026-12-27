# ADR 0683: A module's rewrite keeps its lines, and one record gives its frames Node's columns and names

Status: Accepted
Date: 2026-12-26

> TL;DR: the ES module rewrite never adds or drops a line; what it does to columns, V8's `eval` for a nameless
> function and the file's name are read back from one record per compiled script, in `err.stack` and in CallSites alike.

## Context

A module runs as text compiled by indirect `eval`. ES module frames were 5 to 7 lines off, by module shape, named a
path and `eval`; CommonJS frames on line 1 had the wrapper's columns. Every program that failed in an ES module
pointed at a wrong line, and a minified file, all on line 1, at a wrong place.

## Decision

1. No edit moves a line. The head (parameters, `import.meta`, hoisted exports) stands before the source on line 1,
   the tail after it; `applyEdits` puts back every line end of a range it replaces and refuses generated text that
   holds one. So the line V8 reports is Node's, with no map.
2. Columns: `applyEdits` returns the shifts it made; an imported name's read and its call read as the name's start
   (`EsmReplacement.read`, `call`), a parenthesis on a later line moved up to it. The loader calls the body itself, so its text adds no frame.
3. The loader records file and shifts per script (`setModuleFrames`), the head's length on line 1 among them. The
   realm's default hook (ADR-0581) writes `err.stack` through the projection a guest's hook gets (ADR-0638), as V8
   asks for it. No second correction: the fatal report prints the stack it reads.
4. An ES module's script is named by its URL, as Node's; a path with whitespace, which ends a `sourceURL`, or a quote by
   ADR-0450's escaped identity, read back as the path.
5. V8 calls a nameless function of an `eval` script `eval`: the projection drops that name. The frame of an export's
   getter, which Node has not, is dropped by the getter's name.
6. `export default` of an anonymous function or class gets the name `default` from an object literal's key.

Rejected: a source map applied to the text (a second reader of `err.stack`, and hooks would still see V8's numbers);
one line per edit with a line table (a frame between two edits has no exact answer).

## Consequences

- A record per module: 3 numbers per edit that moves a column. Loading three.js (1.3 MB) and Prettier's one-line
  TypeScript plugin (0.9 MB) costs what it did (CPU time, minimum of 14).
- The default hook makes the text of a frame without handing its CallSite out: a read of ten frames costs 5 µs
  (Node 2.5 µs; the CallSites of a guest's hook 35 µs).
- V8 still writes what no hook sees: the origin of a guest's `eval`, the text after `delete Error.prepareStackTrace`
  (compat modules.md "CJS stack positions", "ESM stack positions").

## Corrections

- 2026-12-27: the record is a compilation's, not a name's, and has its text for `assert(x)`. V8 tells a frame's script
  by `sourceURL` alone, so while a compilation of that name lives another one gets a name of its own, read back as the
  file (`ownScriptURL`): before, a function of a reloaded file lost its columns. The record ends with the module's last
  closure: an outer function captures an object the realm holds weakly, and an unread `error.stack` holds its frames'
  functions. CommonJS text is the string given to `eval`, which V8 keeps as the script's own, with the edits undone
  (`original`): no copy. Heap of the loader in Node: 620 modules of `next` 16.5.3 38.7–39.4 → 39.3–40.0 MB, `require('jsdom')` 13.7 → 14.1 MB.
  `vm.runInThisContext` and `node -e` have no such scope: the newest 16 M characters are kept, and about 100 bytes of
  name and columns for each text. An engine that calls no `prepareStackTrace` (Firefox) keeps one name for all.
  Rejected: a checksum and the file read again (a reload has no old file); `toString` of the outer function (it holds
  the module's bytecode: 1.8 MB for jsdom).
