# ADR 0685: npm keys go to the registry itself, never through the registry proxy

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
  beside the bundle). Two reviews of our own reader each found more places where it was not npm:
  files, `${NAME}`, defaults, `scope`, what scripts are told. The host gives it the files
  (`glue/npm-config/npm-config-loader.ts`) and keeps the choice of the project's directory. 21 KB
  gzip, loaded by a command that is npm; the start does not grow.
- The settings are read where they lie, on each command; a key is in no lock, log, error or environment
  that npm keeps it out of.
- The stored terminal history and process list (`pgrep -a`) have `***` for a key given in a command (`--//host/:_authToken`,
  `user:pass@`). bash writes the line to its history file as typed. Here that file is the site's
  storage: any script of the origin reads it, and the user does not see it is there. The cost: after a
  reload the key is typed again.

Not taken: a key through the proxy by the embedder's consent. It would make every deployment of
rifty a holder of its users' keys; an own registry can allow the page's origin instead.

## Consequences

- A private registry works once it answers CORS preflights for `Authorization`.
- Private packages of registry.npmjs.org cannot be installed; the error says that the key was not sent.
- `registry=https://registry.npmjs.org/` cannot be told from npm's default: it means the connected one.
