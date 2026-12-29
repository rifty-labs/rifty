# ADR 0742: A host names one proxy for the sites that let no page read them

Status: Accepted
Date: 2026-12-29

> TL;DR: option `corsProxy: { url, origins }` of Workbench and SDK, empty by default (D-004). A program's read of a
> listed `https:` origin goes to `<url>/<host>/<path>`: `fetch`, `http`/`https`, git, the original npm. It carries no
> login. A redirect stays inside the list. The proxy itself is the host's.

## Context

Five of ten full-stack templates stop at creation on a site without CORS (Workbench, 2026-12-29; Node makes all ten):
`codeload.github.com` (Nuxt, React Router, Turborepo; Astro by a redirect of `api.github.com`), `ui.shadcn.com/init`.
So do `degit`, `tiged`, `git clone https://github.com/…`, npm's `github:` packages. No code in a page reads such an answer.

Precedents: the registry's route (`registryUrl`/`registryOrigin`, ADR-0528), `RIFTY_GIT_CORS_PROXY` (ADR-0167).

## Decision

1. **One option, one form of address**, that of isomorphic-git's proxies: `<url>/<host>/<path>?<query>`. `origins` are
   exact `https:` origins: the form drops the scheme. All else goes direct, as before.
2. **One place.** `@riftydev/io` `cors-proxy.ts` decides; `fetchHttp` (net: `http`, `https`, sockets, git, npm of the
   image) and guest `fetch` ask it. git has no code of its own but the refusal of an unreachable site.
3. **Reads only:** `GET`, `HEAD`, `POST …/git-upload-pack`, without a login (`Authorization`, or a header named as one: `Private-Token`, `X-Api-Key`). Any other request to a listed site
   goes straight to it, as without the option: `api.github.com` is on the list for its redirect to an archive and
   allows a page's `POST` and token itself. Where the site allows none, the failure says what the proxy does not take.
4. **No login reaches the proxy**, nor cookies or the referrer. It sees the address asked, a token in its query too.
5. **The list is a route, not a fence.** A program can ask the proxy itself, as any page can: the proxy keeps its own list.
6. **Redirects.** The proxy writes a `Location` to a site as `<url>/<host>/<path>`; the browser follows it there and shows
   it to nobody. So a request to a site not listed reaches the proxy, and its answer is refused: `corsProxy.redirect`. A
   `Location` left as it was leads the browser straight to that site, under its CORS. `response.url` is the site's.
7. **`RIFTY_GIT_CORS_PROXY` stays and goes first:** the user's own proxy, trusted with the repository's login.
8. Without the option the refusals name it: `RIFTY_FETCH_FAILED`, `git.cors`.

## Rejected

- A proxy for every address: an open relay, and the program's traffic to any site at a third party.
- Only git and archives by path: `ui.shadcn.com` is neither.
- A default address: D-004.
- Refusing a login or a `POST` to a listed site: it broke `api.github.com`, which works without the option.

## Consequences

- The proxy is the host's code: `@isomorphic-git/cors-proxy` 3 lets git through alone (403 for an archive).
- On the page's own origin it serves other sites' HTML there: it answers with `content-security-policy: sandbox` or
  stands on an origin of its own.
- A host that lists an origin pays for its traffic: GitHub gives a branch whole (`create-turbo`: 67 MB).
- `http.request` gets the answer behind a redirect, never the `3xx` (backlog `net/http-client-egress-follows-redirects`), as outside the proxy.
- The Playground has none yet: the user decides on it.
