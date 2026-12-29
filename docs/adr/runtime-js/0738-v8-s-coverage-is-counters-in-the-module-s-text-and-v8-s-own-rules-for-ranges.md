# ADR 0738: V8's coverage is counters in the module's text and V8's own rules for ranges

Status: Accepted
Date: 2026-12-28

> TL;DR: a page has no `Profiler` domain. When a program starts precise coverage, the loader and `node:vm` put
> counters into the text they compile from then on; what `Profiler.takePreciseCoverage` gives is computed from them
> by V8's rules, at the source's offsets. Nobody asked: one `undefined` check for a module.

## Context

`@vitest/coverage-v8` (Vitest's default) and `jest --coverageProvider=v8` ask an `inspector.Session` for
`Profiler.startPreciseCoverage` and `takePreciseCoverage`; both ended with exit code 1 here. Of 395 public
repositories with an `npm test`, 51 have a script that asks for V8 coverage, 39 of them through Vitest
(the `package.json` scripts of 600 public ones, read 2026-12-28).

Both tools turn the ranges into lines and branches themselves, so ranges that are nearly V8's give another table. The
measure is the table, `lcov.info` and `coverage-final.json` of projects not written for this, byte for byte.

## Decision

1. `v8-coverage/ranges.ts` plans, for one text, where counters stand and which function and block each range is: the
   source positions of V8's parser (`parser-base.h`), its block visitor (`source-range-ast-visitor.cc`,
   `bytecode-generator.cc`), its names (`func-name-inferrer.cc`). `collect.ts` merges and drops ranges as
   `debug-coverage.cc` does. What V8 sees is never reached (after `return`, under `if (false)`) has no functions, as it compiles none. Rules from V8 13.6 (BSD-3-Clause, named in the files), checked against the running V8.
2. A counter is one more edit of the loader's one list (ADR-0636): the loader parses its text as before, the planner
   parses it once more, and an offset in the answer is one in the source. Of two edits of one range a statement's counter
   is the outer and an expression's the inner, so the rewriting of `await` stands between them. `node:vm`'s scripts and `compileFunction` take the same
   edits, as Vitest and jest compile the project's files there.
3. Counters are added where a text is rendered. A plan kept between runs (ADR-0631) holds none, so neither a run with
   coverage nor one without can read the other's text. `node:vm`'s memo of texts has a key of its own for counted ones.
4. `coverage-edits.ts` is one slot, empty until a session starts. The planner and the session are in the file of
   members the first use reads (ADR-0640), not in the start bundle.
5. `inspector.Session` answers `Profiler.enable`, `disable`, `startPreciseCoverage` (with `callCount` and `detailed`),
   `takePreciseCoverage`, `stopPreciseCoverage`, for one session at a time; the process's end stops it, as the next program may run in the same realm. jest posts three methods beside them:
   `Debugger.enable` gives a `debuggerId`, `Debugger.disable` nothing, `HeapProfiler.collectGarbage` answers and
   collects nothing (jest asks for it to free the last test file in Node, nodejs/node#44364; no counter depends on it).
   Every other method, and listening for any event, is a `NotImplementedError`: none is ever sent, and a program that
   waits for one would hang.

6. `NODE_V8_COVERAGE` (c8) starts the same counters before a program's first file and writes Node's JSON as the process ends
   (`v8-coverage/process.ts`), one measured program for a realm; the maps are those Node's own cache keeps (ADR-0670).

## Not V8's

- A call that ends in its own parameters (`({ x }) => x` with no argument) is not counted: the counter stands in the
  body. Before the parameters nothing can count and leave `length` as it is.
- A `startPreciseCoverage` after a stop finds functions compiled before it without block counts in V8, until they are
  compiled again; here they have them.
- A text loaded before the first start is not in the answer (V8: its functions, without blocks).
- A generator made and never asked for a value is not counted, nor is what follows a labelled `try` left by `break`
  uncounted.
- An error's message that quotes a counted expression shows the counter (`o?.[((ª.k[1]++) , "b")] is not a function`,
  V8 prints it from the text), and so does `const [x] = await undefined`. `Function.prototype.toString` gives the
  function's own text, but in a file that holds a form feed before a vertical tab.
- A field with a computed name and an anonymous function, first in a class whose constructor gives one object twice,
  is a `TypeError`.
- A text that acorn cannot read and V8 can, or an expression nested deeper than acorn's stack (some 2 000 terms), is
  run uncounted and is not in the answer; nor is a `vm` script without a `filename`. Two URLs of one file that differ
  in a query are one entry.
- Of 4 670 functions of 223 packages' main files (2026-12-29) 3 have other ranges, 30 another name.

## Cost

Off: one look at an empty slot for a text that runs (`off.test.ts`), nothing parsed, walked or added. On: transform of acorn (225 KB) 14 → 40 ms, of rollup (923 KB) 65 → 201 ms;
the text ×1.15–1.22.

## Rejected

- istanbul's counters behind V8's method names: other ranges, another table.
- Refusing V8 coverage for good: the default of the most used runner stays broken.
- Chromium's own `Profiler` through a debugger: a page cannot attach one to itself.
