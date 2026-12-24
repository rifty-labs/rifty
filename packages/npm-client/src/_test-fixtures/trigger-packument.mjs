/**
 * The packument of a package a twin stands in for, over the twin's: npm picks the version from it.
 * Its tarballs are never served: an install that asks for one gets no substitute.
 */
export function triggerPackument(name, twin) {
  const versions = Object.keys(twin.versions).map((version) => {
    const tarball = `https://registry.test/never-served/${name}-${version}.tgz`;
    return [version, { name, version, ...BINS[name], dist: { tarball, integrity: NO_BYTES } }];
  });
  return { name, 'dist-tags': twin['dist-tags'], versions: Object.fromEntries(versions) };
}

const BINS = {
  esbuild: { bin: { esbuild: 'bin/esbuild' } },
  'sass-embedded': { bin: { sass: 'dist/bin/sass.js' } },
};

const NO_BYTES = `sha512-${btoa(String.fromCharCode(...new Uint8Array(64)))}`;

const TWINS = {
  esbuild: 'esbuild-wasm',
  lightningcss: 'lightningcss-wasm',
  'sass-embedded': 'sass',
};

/** The twin whose packument makes the trigger's, for a registry that lists only twins. */
export const twinOf = (name) => TWINS[name];
