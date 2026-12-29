---
area: npm-client
status: draft
title: "`@rollup/plugin-terser`, and `vite build` with `vite-plugin-pwa`, end in no-COI"
created: 2026-12-28
why: "The plugin minifies in `worker_threads.Worker`, which no-COI refuses, so the build exits 1; `workbox-build` puts the plugin into every production service worker."
user_story: As a developer with a Vite PWA in a no-COI host, I want `vite build` to end well, but today it exits 1 on the service worker.
sources: [https://github.com/rollup/plugins/tree/master/packages/terser, https://vite-pwa-org.netlify.app/guide/]
---

## Context

2026-12-28, no-COI SDK in Chromium, main `91b9ae1e0f`: Vite 7.3.6 with `vite-plugin-pwa` 1.x. The page is built,
then `error during build: Error: Unable to write the service worker file. 'Not implemented: worker_threads.Worker
(no-COI toolchain Workers require a separate event loop; use cross-origin isolation and the kernel-backed
runtime)'`, exit 1. Node 24.16 and COI: exit 0.

`workbox-build` (`build/lib/bundle.js`) adds `@rollup/plugin-terser` when its `mode` is `production`; the plugin
starts a pool of Workers for any input, one file too. Read, not run: `workbox: { mode: 'development' }` leaves the
plugin out.

## Question

Can no-COI give a Worker with an event loop of its own (`runtime-js/parallel-worker-threads`)? The build then needs
nothing of its own. Not by the package's name.
