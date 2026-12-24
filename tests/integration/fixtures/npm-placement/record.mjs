// Re-records `packuments.json`: every version the sets below can select, dependency fields only.
//   node tests/integration/fixtures/npm-placement/record.mjs <registry base URL>
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const semver = createRequire(
  new URL('../../../../packages/runtime-js/package.json', import.meta.url),
)('semver');
const base = process.argv[2];
const sets = JSON.parse(readFileSync(new URL('./sets.json', import.meta.url), 'utf8'));
const FIELDS = [
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
  'os',
  'cpu',
];
const loading = new Map();
const kept = new Map();

function packument(name) {
  let pending = loading.get(name);
  if (!pending) {
    pending = fetch(`${base.replace(/\/$/, '')}/${name.replace('/', '%2f')}`, {
      headers: { accept: 'application/vnd.npm.install-v1+json' },
    }).then((response) => {
      if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
      return response.json();
    });
    loading.set(name, pending);
  }
  return pending;
}

async function select(name, range) {
  const alias = /^npm:(.+)@([^@]+)$/.exec(range);
  if (alias) return select(alias[1], alias[2]);
  const { versions } = await packument(name);
  const version = semver.maxSatisfying(Object.keys(versions), range, { loose: true });
  if (version === null) throw new Error(`${name}@${range}: no version`);
  const recorded = kept.get(name) ?? {};
  kept.set(name, recorded);
  if (recorded[version]) return;
  const manifest = versions[version];
  recorded[version] = Object.fromEntries(
    FIELDS.filter((field) => manifest[field]).map((field) => [field, manifest[field]]),
  );
  const peers = Object.entries(manifest.peerDependencies ?? {}).filter(
    ([dep]) => !manifest.peerDependenciesMeta?.[dep]?.optional,
  );
  const edges = Object.entries({
    ...Object.fromEntries(peers),
    ...manifest.dependencies,
    ...manifest.optionalDependencies,
  });
  await Promise.all(edges.map(([dep, wanted]) => select(dep, wanted)));
}

for (const step of Object.values(sets).flat()) {
  await Promise.all(Object.entries(step).map(([name, range]) => select(name, range)));
}
const names = [...kept.keys()].sort();
const lines = names.map((name) => {
  const versions = Object.keys(kept.get(name)).sort(semver.compare);
  const entries = versions.map((version) => [version, kept.get(name)[version]]);
  return `  ${JSON.stringify(name)}: ${JSON.stringify(Object.fromEntries(entries))}`;
});
writeFileSync(new URL('./packuments.json', import.meta.url), `{\n${lines.join(',\n')}\n}\n`);
