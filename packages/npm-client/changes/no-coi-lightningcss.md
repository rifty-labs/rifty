- Without cross-origin isolation `npm install` and `npm ci` install the `lightningcss` the lock pins, or the newest in
  range, as npm does. It was 1.32.0 for every project, and `^1.33.0` (Vite 8.2 and later, Tailwind 4) was refused as
  `Not implemented: lightningcss.version`.
- `lightningcss` 1.23.0 to 1.31.1 installs, with isolation and without; it was refused as `shadow-registry.lightningcss`.
- Without cross-origin isolation `npm install` of a project with rolldown (Vite 8) warns that rolldown will not run.
