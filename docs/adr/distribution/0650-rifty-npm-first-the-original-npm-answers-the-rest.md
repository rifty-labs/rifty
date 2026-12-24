# ADR 0650: Rifty npm first, the original npm answers the rest

Status: Accepted
Date: 2026-12

> TL;DR: `npmImageMode: 'fallback'` keeps rifty's install and scripts, hands every other npm
> command to npm 11.21.3 from the image, fetched by the first of them; typed `npm` and `npm`
> started by a program take one table.

## Context

ADR-0612 mounts the original npm for everything: its install takes 95 s for a Next.js project and
knows no substitutes for native packages. rifty's own npm installs, but `ls`,
`view`, `config`, `pkg`, `run` with no name did not exist, and a program that starts `npm`
(`exec('npm config get registry')`) got ENOENT.

## Decision

- **One table** (`glue/npm-route.ts`) over npm's own reading of its arguments (nopt, aliases,
  abbreviations; compared to the vendored npm by `npm-route.parity.test.ts`):
  - rifty: `install`, `uninstall`; a script by its name, with its arguments;
  - refused by name, with the way out: what changes the tree rifty keeps the record of (`ci`,
    `update`, `dedupe`, `prune`, `rebuild`, `link`, `audit fix` …). The original would drop the substitutes;
  - the original: the rest, a script with other options (`--if-present`) included.
- **`npm` in a guest is `node <npm-cli.js>`**: by name on PATH, in `sh -c`, by `npm_execpath`. The
  process asks the table on entry. So it has a pid, stdio, signals and a cwd as any program has, and
  no second way to start a command exists.
- **The image comes late.** The owner mounts it on the first need (sync RPC `npm.mount` from a
  guest). A failed fetch fails that command, exit 1; the others work, the next need tries again. A command
  that ends takes its fetch with it.
- **The connected registry** is in npm's builtin config in the image, under every other source: a
  project's `.npmrc` goes before it.
- **`npx`**, typed or in `sh -c`, stays rifty's for a bin of the project; other forms, and `npx`
  started by name (`execFile('npx')`), are the original npx.
- `npm ci` moves to rifty's side when its installer keeps npm's lock as npm does.
- **An install a program starts runs in the owner**, where typed ones queue (admission, stamp, Eddy).
  Its npm process asks by `npm.install` (sync RPC): start, then short calls for the output so far,
  50 ms apart on its own timer. A call that waited for the install would hold every process on the
  way to the owner. SIGINT and SIGTERM stop the install and end the process by the signal; a killed
  process, or its killed parent, stops it through the caller's `detached`. For that every no-COI process is
  a caller of its own: a child names the ones it starts to the owner.
- `replace` (ADR-0612) stays the default of the packages. The Playground takes `fallback`.

## Consequences

- The original reads rifty's tree: substitutes show in `ls`, `sbom`, `explain`
  (`docs/public/compat/package-tooling.md`).
- Two script runners print different banners (`backlog/npm-client/npm-run-script-banner`).
- A no-COI sandbox fetches the image again after a typed original command: its Worker is replaced
  (ADR-0581). HTTP caching is the host's.

## Alternatives

- Dispatch in the shell only: a program that runs `npm_execpath`, or `execFile('npm')`, misses it.
- The original for everything (ADR-0612), for its placement, tags, `overrides`, workspaces and install
  scripts. Refused by a measurement, 2026-12-23: the bar was about 2x Node. GitHub runner, built
  Playground, one registry cache, `--ignore-scripts`, median of 3; seconds, cold / again / `npm ci`:

  | | Node 24.16.0 | original | rifty's |
  |---|---|---|---|
  | jest 30 | 4.5 / 0.5 / 1.6 | 48 / 2.0 / 32 | not measured |
  | Nest 12 template | 8.2 / 0.7 / 4.0 | 128 / 2.0 / 96 | 6.0 / 3.3 / 2.8 |

  The measured base refused jest (its command is claimed twice, fixed in #1045; its install scripts,
  ADR-0649). Not for the table: with both, 285 packages in 16.3 s on a developer's machine, scripts run.
  80-90% of the original's time is its synchronous file calls to the owner. Without all of them its own
  work is still 2.1-2.75x Node's whole install, so no faster file path reaches the bar. Nor does it know
  the substitutes. Peak browser memory on Nest: 3.1 GB, rifty's 2.2 GB. So rifty's npm gets what it lacks,
  install scripts first (`backlog/npm-client/postinstall-scripts`). Reopen only with new numbers.
