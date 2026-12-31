---
area: perf
status: draft
title: The ESM transform store's key encodes again the text a module file was just decoded to
created: 2026-12-31
why: a load of `pnpm.mjs` spends about 14 ms of CPU on UTF-8 that the file's read already had; reusing those bytes was tried in PR #2032 and dropped, a wrong plan could reach another process
sources: [PR #2032 (tried and removed there), docs/adr/runtime-js/0631-a-process-reuses-the-session-s-esm-transform-plan-for-the-same-bytes-at-a-guest-writable-path.md]
code: [packages/runtime-js/src/module-loader/esm-transform-store.ts, packages/runtime-js/src/module-loader/resolved-module-read.ts, packages/runtime-js/src/ipc/worker-realm-compat.ts]
---

## Context

The store's key is SHA-512 of the source's UTF-8 (ADR-0631). The client encodes the source for it, though the loader
has just decoded that source from the file's bytes. PR #2032 handed the client those bytes with the text (a hint);
the key stayed the same.

Gain, quiet machine, `26d0afa558` against its merge base `3630822f26`, COI Workbench, 10 interleaved pairs, medians
(the head also found line ends without a pattern; that part stayed). CPU, in Node on a loaded server: about 14 ms of the
encoding and its surrogate check, about 3 ms of the line ends:

| row | difference | pairs won |
|---|---:|---:|
| `pnpm install` no-op | −6.5 % (−25.6 ms) | 10/10 |
| `pnpm install --frozen-lockfile` | −3.7 % (−28.1 ms) | 10/10 |
| `pnpm add express` cold | −2.0 % (−26.7 ms) | 10/10 |

Why it was dropped: the key is made of the bytes, the plan of the text, and a program reaches what stands between.
Its plan is then stored under the file's key, and the next process of the session runs it without an error. Three cases,
each reproduced through the real loader and store client:

1. A program replaced `TextDecoder.prototype.decode`: its module's text is its own (Node 24.16.0 hears that `decode` for
   `import` too: parity `modules/esm-own-text-decoder`). A clean second process exported `y` for `x`.
2. The loader's decoder instance is shared and reaches the program as `this`: a getter left a character's first byte in it
   (`stream: true`) and returned the genuine `decode`. Only two programs that both do so harm each other.
3. rifty replaces `decode` itself in a Node Worker realm (`ipc/worker-realm-compat.ts`), and its wrapper calls
   `orig.call`, a live `Function.prototype.call`. Loader loaded after the wrapper: `decode` captured at load is the
   wrapper, and a replaced `call` gives case 1 again. Loader loaded before it: the captured `decode` is not the realm's,
   and a hint given only for the captured one is never given. The product has the second order by the static import graph
   of `workers/kernel-worker-entry.ts` (not observed in a browser).

A hint given only before any guest code gains nothing for `pnpm.mjs`: `bin/pnpm.mjs` (11.5.2) runs first, then imports it.

## Question

Can the key be made without encoding the text again, and stay the key of the very text the plan is made of?

If the key is made of the file's bytes, it has to meet, from the three cases:

- the bytes make a key only for a text that rifty's own code made of them, with intrinsics captured before guest code, on
  state no program gets, that code the same in every host; a text of a program's own `decode`, heard for `import` as in
  Node, is keyed by itself;
- proof of the gain is a count in a browser, on the product's path, of the loads whose source was not encoded for the key.
  Rows in Node do not see the wrapper of case 3: they were all green, «no source encoded» among them, with no hint given
  in the product's order.
