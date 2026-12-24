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
  - rifty: `install`, `uninstall`; a script by its name with `-- <arguments>`;
  - refused by name, with the way out: what changes the tree rifty keeps the record of (`ci`,
    `update`, `dedupe`, `prune`, `rebuild`, `link`, `audit fix`, `init --workspace` …). The original would drop the substitutes;
  - the original: the rest, a script with other options (`--if-present`) included.
- **`npm` in a guest is `node <npm-cli.js>`**: by name on PATH, in `sh -c`, by `npm_execpath`. The
  process asks the table on entry. So it has a pid, stdio, signals and a cwd as any program has, and
  no second way to start a command exists.
- **The image comes late.** The owner mounts it on the first need (sync RPC `npm.mount` from a
  guest). A failed fetch fails that command, exit 1; the others work, the next need tries again. A command
  that ends takes its fetch with it.
- **`npx`**, typed or in `sh -c`, stays rifty's for a bin of the project; other forms, and `npx`
  started by name (`execFile('npx')`), are the original npx.
- `install` and `uninstall` started by a program are refused by name until they are routed to the
  owner: `backlog/npm-client/npm-install-from-a-program`.
- `npm ci` moves to rifty's side when its installer keeps npm's lock as npm does.
- `replace` (ADR-0612) stays the default of the packages. The Playground takes `fallback`.

## Consequences

- The original reads rifty's tree: substitutes show in `ls`, `sbom`, `explain`
  (`docs/public/compat/package-tooling.md`).
- Two script runners print different banners (`backlog/npm-client/npm-run-script-banner`).
- A no-COI sandbox fetches the image again after a typed original command: its Worker is replaced
  (ADR-0581). HTTP caching is the host's.

## Alternatives

- Dispatch in the shell only: a program that runs `npm_execpath`, or `execFile('npm')`, misses it.
- The original for everything: ADR-0612, slower and without substitutes.
