// Recorded 2026-12-23. From repo root with Node 24.16.0:
// node tests/browser-unit/fixtures/npm-real-project/record.ts
// The registry's own packuments, cut to the one version the project of
// tests/registry-locks/bu-npm-real-project resolves and to the fields an install reads.
import { writeFileSync } from 'node:fs';
import { registryUpstream } from '../../../../tools/registry/src/registry-mode.ts';

const FIELDS = [
  'name',
  'version',
  'bin',
  'scripts',
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
  'os',
  'cpu',
  'libc',
] as const;
type Manifest = Partial<Record<(typeof FIELDS)[number], unknown>> & {
  readonly dist: { readonly tarball: string; readonly integrity: string };
};
interface Packument {
  readonly name: string;
  readonly 'dist-tags': { readonly latest: string };
  readonly versions: Record<string, Manifest>;
}

// Use the same public origin as replay, even on a machine configured with a mirror.
const upstream = registryUpstream({});
const packuments: Record<string, Packument> = {};
async function record(name: string, version: string) {
  const response = await fetch(`${upstream.replace(/\/$/, '')}/${name.replace('/', '%2F')}`);
  if (!response.ok) throw new Error(`${name} ${response.status}`);
  const { versions } = (await response.json()) as Packument;
  const published = versions[version];
  if (published === undefined) throw new Error(`${name}@${version} is not published`);
  const { tarball, integrity } = published.dist;
  const manifest: Manifest = {
    ...Object.fromEntries(
      FIELDS.flatMap((key) => (key in published ? [[key, published[key]]] : [])),
    ),
    dist: { tarball, integrity },
  };
  packuments[name] = {
    name,
    'dist-tags': { latest: version },
    versions: { [version]: manifest },
  };
  return manifest;
}

await record('bcrypt', '6.0.0');
await record('bcryptjs', '3.0.3');
await record('node-addon-api', '8.9.2');
await record('node-gyp-build', '4.8.4');
await record('core-js', '3.50.0');
const typescript = await record('typescript', '7.1.2');
for (const [name, version] of Object.entries(
  typescript.optionalDependencies as Record<string, string>,
))
  await record(name, version);
writeFileSync(
  new URL('./packuments.json', import.meta.url),
  `${JSON.stringify(packuments, null, 2)}\n`,
);
