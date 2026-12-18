import { ROLLUP_NATIVE_SHIM } from '../rollup-shim.ts';

// Only the trigger paths ship in Node Workers. The owner supplies rules on first use.
// A type-only manifest may defer the name check to the parent package scope.
const triggers = /* @__PURE__ */ new Map([
  ['rollup', ['dist/native.js']],
  ['lightningcss', ['node/index.js', 'node/index.mjs']],
]);
export const isBrowserTwinPackage = (name: string) => triggers.has(name);

export function matchesBrowserTwin(path: string, name: string | undefined) {
  for (const [key, paths] of triggers)
    if ((name === undefined || key === name) && paths.some((p) => path.endsWith(`/${p}`)))
      return true;
  return false;
}

export function needsBrowserTwin(name: string, subpath: string, bytes: Uint8Array) {
  return (
    triggers.get(name)?.includes(subpath) &&
    !(name === 'rollup' && new TextDecoder().decode(bytes) === ROLLUP_NATIVE_SHIM)
  );
}
