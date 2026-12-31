- Without cross-origin isolation a program that loads rolldown (Vite 8, Vitest on it) ends with exit code 1 and
  `Not implemented: worker_threads.Worker.shared-memory`. Vite 8.4 with Vitest 5 hung.
