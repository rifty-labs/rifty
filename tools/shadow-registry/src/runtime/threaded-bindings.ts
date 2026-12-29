// Bindings that work in threads over shared memory. The installer asks too: no import here, or a
// plain `npm install` loads what prepares twins (packed proof `no-coi-install-browser-proof.mjs`).

// Their threads start inside the wasm, which waits for ever where `Worker` is refused.
const threaded = /* @__PURE__ */ new Map([
  ['@rolldown/binding-wasm32-wasi', ['rolldown-binding.wasi.cjs']],
  ['@img/sharp-wasm32', ['index.cjs', 'lib/sharp-wasm32.node.js']],
]);
const usersOfThreaded: Readonly<Record<string, string>> = {
  '@rolldown/binding-wasm32-wasi': 'rolldown',
  '@img/sharp-wasm32': 'sharp',
};
/** The package that runs on it, as people know it. */
export const runsOnThreads = (name: string): string | undefined => usersOfThreaded[name];
/** Loaded without cross-origin isolation, it never ends. */
export const needsThreads = (name: string, subpath: string) =>
  threaded.get(name)?.includes(subpath) === true;
export function matchesThreaded(path: string, name?: string) {
  for (const [key, paths] of threaded)
    if ((name === undefined || key === name) && paths.some((p) => path.endsWith(`/${p}`)))
      return true;
  return false;
}
export const threadsRefused = (what: string) =>
  `${what} shares memory with its threads, and the page is not cross-origin isolated`;
