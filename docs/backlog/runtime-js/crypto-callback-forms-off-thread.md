---
area: runtime-js
status: draft
title: node:crypto's callback forms (scrypt, pbkdf2, generateKeyPair) compute on the program's thread
created: 2026-12-23
why: Node computes them on its thread pool; in rifty timers, sockets and other requests wait until the bytes are there
user_story: As a dev whose server answers while a password is hashed or a key is made, I want the callback forms off the program's thread, but today they stop it.
sources: [ADR-0630, docs/public/compat/crypto.md]
code: [packages/runtime-js/src/node-crypto/host.ts, packages/runtime-js/src/node-crypto/load.ts]
---

## Context

Not wrong output: same bytes and errors as Node, always asynchronous; a wait, so a 10 ms timer set
before a long pbkdf2 fires after its callback (Node: before). Kept so on 2026-12-23: a
project has one developer or agent, and production throughput is a non-goal.

`http` server in the Workbench terminal, Chromium 148, median of 9 (scrypt, pbkdf2), ms; the machine
was loaded (load 60–100), so approximate:

| One login | rifty: answer / thread held | rifty: 5 at once | Node: answer / thread held | Node: 5 at once |
|---|---|---|---|---|
| scrypt N=16384 r=8 (default) | 48 / 47 | 235 | 32 / 3 | 122 |
| scrypt N=16384 r=16 (better-auth) | 97 / 97 | 508 | 69 / 2 | 159 |
| pbkdf2 sha256, 100,000 | 56 / 56 | 265 | 15 / 3 | 72 |
| pbkdf2 sha512, 210,000 | 173 / 173 | 825 | 86 / 2 | 264 |
| pbkdf2 sha256, 600,000 | 329 / 329 | 1633 | 78 / 3 | 273 |

`generateKeyPairSync('rsa')`, the same place, median / worst seen (the prime search is random, so a
run may be longer):

| Bits | rifty | Node |
|---|---|---|
| 2048 (30 runs) | 217 / 831 | 34 / 84 |
| 4096 (9 runs) | 2569 / 4378 | 336 / 631 |

Ctrl+C and `child.kill()` end a program inside a generation (`tests/e2e/jwt-login.spec.ts`).

Reopen when a real project breaks by it: a timeout that fires, a heartbeat or a WebSocket ping that is
missed; latency alone is not enough. Likeliest: 4096-bit RSA keys made while a server runs.

## Options or Next

One helper Worker per program, started by the first callback call, given the compiled module: about 200
lines and its tests. It needs an entry for the raw job, a keepalive while a job runs, results dropped after
`process.exit`, and a fall back to the program's thread where a Worker cannot start. Cost: a second
wasm instance and `worker-src blob:` in an embedder's CSP. One helper frees the thread but is still
serial; Node's pool runs four jobs at once.

## Reversibility

REVERSIBLE — the callback forms keep their signatures.
