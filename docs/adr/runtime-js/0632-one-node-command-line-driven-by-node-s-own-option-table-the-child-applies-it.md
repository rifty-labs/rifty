# ADR 0632: One node command line, driven by Node's own option table; the child applies it

Status: Accepted
Date: 2026-12

> TL;DR: every `node …` line — terminal, `spawn`, `fork`, `#!`, sh `exec`, `NODE_OPTIONS`, a Worker's
> `execArgv` — goes through one parser over Node 24.16.0's own option table. A launcher only asks what
> the line starts; the started process reads its options itself. An option whose effect rifty cannot
> deliver is `NotImplementedError('node.option.<--name>')` everywhere; one the program can run without is a stderr line.

## Context

Three lists decided on options: the terminal's classifier (`-e`/`-p`, all else `bad option`), the
fork/Worker compiler of ADR-0449 (three flags, all else a named gap) and the sh `exec` check (none). So
`node --no-warnings x.js` worked nowhere, `node -r` worked in `fork` and not in the terminal, and
`NODE_OPTIONS` was ignored without a word.

## Decision

1. **The table** (`internal/node-option-table.ts`) is Node's `getCLIOptionsInfo()`: name, type, admitted in
   `NODE_OPTIONS`, per-process, aliases — plus the V8 flags people type. Each option also has one of three
   supports: honoured, accepted without effect (engine tuning, caches, a browser's own TLS store), gap.
   A gap stops the program only where running on would change its result without a word (`--import`,
   `--lite-mode`; `--inspect-brk` waits in Node). A missing diagnostic (`--enable-source-maps`,
   `--inspect`, `--cpu-prof`), a feature whose own use fails (`--experimental-vm-modules`) and a limit
   rifty does not hold (`--max-http-header-size`) are named once on stderr and the program runs: `NODE_OPTIONS=--enable-source-maps node dist/server.js` and
   `NODE_OPTIONS=--experimental-vm-modules jest` are ordinary lines.
   `node-command-line.test.ts` compares it with live Node.
2. **The parser** (`internal/node-command-line.ts`) follows `node_options-inl.h`: `_` = `-`, aliases, `--`,
   operands, negation, Node's and V8's refusals in their words (exit 9).
3. **Launchers classify** (`classifyNodeInvocation`): version, usage error, eval, entry — or the gap,
   before any child. They carry `execArgv` as spelled and apply nothing.
4. **The child applies** (`builtins/node-entry-options.ts`, first act of `runNodeEntry`): env files,
   `NODE_OPTIONS`, `execArgv`, then the realm record (ADR-0449), `process` aliases, title, stack limit. So a
   `NODE_OPTIONS` set in a `.env` file or by a parent's `spawn` env acts alike on every host. node-entry
   stays v6: its `execArgv` is a list of strings.
5. **A Worker's** options are parsed at its constructor, as Node throws there
   (`ERR_WORKER_INVALID_EXEC_ARGV`), the process-wide ones being refused.

## Consequences

- One place to turn a gap into a feature (`--import`, `--enable-source-maps`, `--watch` follow).
- That line is on the child's stderr: a parent that takes any stderr for a failure sees one.
- An "accepted without effect" option is a claim about programs, not about V8: `--max-old-space-size` sets
  no limit. `--expose-gc` was named and `gc` stayed absent until 2026-12-29: it is honoured since, V8 collects in
  the call that asks for more memory than there is (`internal/v8-flags.ts`, compat process.md).
- V8 has hundreds of flags; one outside the table is reported as Node reports an unknown one.
- Corrects ADR-0449 §Decision 2 (the three-flag compiler) and its explicit gaps, ADR-0595 §5 and
  ADR-0618's refusal of `exec node <option>`.

## Rejected

- **Options resolved by the launcher and sent as a structure**: `NODE_OPTIONS` and env files belong to the
  child's environment and cwd; each launcher would repeat them, and the terminal's owner realm would read
  the project's `.env`.
- **A list of flags to ignore**: hides the ones that change results.

## Corrections

- 2026-12-26 — §1: `--enable-source-maps` is honoured (ADR-0670), no longer a missing diagnostic.
