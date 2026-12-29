// Bindings that work in threads over shared memory. The installer asks too: no import here, or a
// plain `npm install` loads what prepares twins (packed proof `no-coi-install-browser-proof.mjs`).

// Their threads start inside the wasm, which waits for ever where `Worker` is refused.
const threaded = /* @__PURE__ */ new Map([
  ['@rolldown/binding-wasm32-wasi', ['rolldown-binding.wasi.cjs']],
]);
export const isThreadedPackage = (name: string) => threaded.has(name);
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
