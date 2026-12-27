# ADR 0685: Packages come from the registry of npm's settings, no key passes the proxy

Status: Accepted
Date: 2026-12

> TL;DR: `npm install` takes each package from the registry npm's settings name for it; what the
> embedder's proxy serves goes through the proxy without a key, any other registry is asked by the
> page itself, with its key.

## Context

`@acme:registry=` and `registry=` were read by nobody: `@acme/secret` came from the common registry,
which anyone can publish to (dependency confusion). npm 11.21.3 asks the registry of the scope and
sends the key `.npmrc` has for that address. In a browser a registry answers a page only when it
allows it (CORS). npm's own does for public metadata, not for a request with `Authorization`. The
proxy of the embedder has no such limit, and is someone else's server.

## Decision

- One composition by the package's name (`glue/npm-registries.ts`) over two clients. The proxy's
  client is never handed a key; the direct one sends it as npm's `auth.js` picks it.
- The proxy serves npm's registry and `registryOrigin`, in any directory of it. All the rest is direct.
- A refusal names the registry and the reason. It never goes on to the common registry.
- A project with a registry of its own does not ask Eddy: it resolves against the connected one, and
  the names of private packages are not its business.
- npm's own code reads the settings: `@npmcli/config`, `auth.js` of npm-registry-fetch and
  `@npmcli/redact` of 11.21.3 (ISC; bundled by `tools/publishing/generate-npm-arborist.mjs`, licenses
  beside the bundle). Two reviews of a reader of our own each found more places where it was not npm:
  files, `${NAME}`, defaults, `scope`, what scripts are told. The host gives it the files
  (`glue/npm-config/npm-config-loader.ts`) and keeps the choice of the project's directory. 21 KB
  gzip, loaded by a command that is npm; the start does not grow.
- One reading, `readNpm` (`glue/npm-scripts.ts`): of what npm was given, its words, environment and
  directory. A typed npm, a program's (the owner reads what the program passed, not what its process
  made of it) and an install nobody typed (opening a project: `npm install` of a
  new terminal at the root; `toolchain.install`: that of `project.run`, which has no terminal's variables,
  ADR-0624) all begin there, and what npm refuses is refused there. A second reader, for the resolver or for what a flag means,
  was wrong each time: three reviews found a registry or a key that npm would not have used. What the
  settings come to is compared with npm over every combination
  (`tests/integration/npm-settings-table.parity.test.ts`).
- A project's packages are asked from the resolver only once its settings and its lock (without one, npm's record in `node_modules`) are read, and only
  when all of them are in the connected registry.
- The settings are read where they lie, on each command; a key is in no lock, log, error or environment
  that npm keeps it out of.
- `PWD` is what npm was given. The shell gives it to its programs, as bash does; the reader adds none.
- A line that may hold npm's key or a login in an address is not in the stored terminal history at all. bash writes it as typed; here
  the file is the site's storage: any script of the origin reads it, and the user does not see it is
  there. A masked line would lose the key all the same, and each new spelling of a key would be a leak.
- A process list has npm by its operands, as npm titles its own process, not by its flags.

Not taken: a key through the proxy by the embedder's consent. It would make every deployment of
rifty a holder of its users' keys; an own registry can allow the page's origin instead.

Rejected: `redirect: 'error'` for a request with a key before Chromium 119. It breaks every registry with
its tarballs on a CDN, and where to redirect is said by the registry the user trusted with the key.

## Consequences

- A private registry works once it answers CORS preflights for `Authorization`.
- Before Chromium 119 a redirect to another origin takes the key along. `fetch` shows no address of a
  redirect, so it is not followed by hand; README and compat say it.
- Private packages of registry.npmjs.org cannot be installed; the error says that the key was not sent.
  An optional one is left out, as npm does with what it cannot get, and a warning says why: npm with
  the key would have it.
- `registry=https://registry.npmjs.org/` cannot be told from npm's default: it means the connected one.
