- Without cross-origin isolation `npm install` and `npm ci` install the esbuild the lock pins, or the newest in range, as
  npm does (ADR-0543). It was 0.28.0 for every project: a lock with another version in range got 0.28.0, and Vite 5 and 6
  were refused as `Not implemented: esbuild.version`. They now install and build.
