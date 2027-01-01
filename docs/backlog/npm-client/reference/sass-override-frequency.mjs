// Probe, not a lane test: how often `package.json#overrides` names `sass` / `sass-embedded` beside sass-embedded.
// 1. this repository's tracked package-lock.json + package.json (the corpus of neighbouring audit tasks);
// 2. GitHub code search, read-only through `gh api` (needs `gh auth`): total counts, then the first PAGES pages of
//    100 in GitHub's best-match order — NOT a random sample; each blob fetched and parsed. NO_GITHUB=1: part 1 only.
// Run from the repo root: node docs/backlog/npm-client/reference/sass-override-frequency.mjs [PAGES=3]
// Output of 2027-01-01: sass-override-frequency.out
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** The package a key names: `[parent>]name[@range]`. */
const keyName = (key) => /^@?[^@]+/.exec(key.split('>').pop())?.[0];
const keysDeep = (rules, out = []) => {
  if (rules && typeof rules === 'object')
    for (const [key, below] of Object.entries(rules)) {
      out.push(keyName(key));
      keysDeep(below, out);
    }
  return out;
};
const valuesDeep = (rules, out = []) => {
  if (typeof rules === 'string') out.push(rules);
  else if (rules && typeof rules === 'object')
    for (const below of Object.values(rules)) valuesDeep(below, out);
  return out;
};
const ALIAS = /^npm:sass-embedded@/;
/** The forms of one package.json. */
function formsOf(manifest) {
  const deps = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.optionalDependencies,
    ...manifest.peerDependencies,
  };
  const rules =
    manifest.overrides && typeof manifest.overrides === 'object' ? manifest.overrides : undefined;
  const names = keysDeep(rules);
  const nested = Object.entries(rules ?? {}).find(([key]) => keyName(key) === 'sass-embedded')?.[1];
  return {
    hasOverrides: rules !== undefined,
    sassEmbeddedInDeps: 'sass-embedded' in deps,
    sassKey: names.some((name) => name === 'sass' || name === 'sass-embedded'),
    nestedSassUnderSassEmbedded:
      !!nested &&
      typeof nested === 'object' &&
      Object.keys(nested).some((key) => keyName(key) === 'sass'),
    topLevelSass: rules?.sass !== undefined,
    aliasInOverrides: valuesDeep(rules).some((value) => ALIAS.test(value)),
    aliasInDeps: Object.values(deps).some(
      (value) => typeof value === 'string' && ALIAS.test(value),
    ),
    rules,
  };
}

// 1. This repository.
const files = execFileSync('git', ['ls-files', '-z'], {
  encoding: 'utf8',
  maxBuffer: 1 << 26,
}).split('\0');
const locks = files.filter((file) => /(^|\/)package-lock\.json$/.test(file));
const manifests = files.filter((file) => /(^|\/)package\.json$/.test(file));
const withSassEmbedded = new Set(
  locks.filter((path) => {
    try {
      const { packages = {} } = JSON.parse(readFileSync(path, 'utf8'));
      return Object.entries(packages).some(
        ([at, entry]) =>
          /(^|\/)node_modules\/sass-embedded$/.test(at) || entry.name === 'sass-embedded',
      );
    } catch {
      return false;
    }
  }),
);
const local = manifests.flatMap((path) => {
  try {
    const forms = formsOf(JSON.parse(readFileSync(path, 'utf8')));
    return [
      { path, ...forms, inTree: withSassEmbedded.has(join(dirname(path), 'package-lock.json')) },
    ];
  } catch {
    return [];
  }
});
const listed = (pick) => {
  const paths = local.filter(pick).map(({ path }) => path);
  return `${paths.length}${paths.length ? ` ${JSON.stringify(paths)}` : ''}`;
};
console.log(
  '## 1. tracked package-lock.json / package.json of this repository (rifty fixtures, not user projects)',
);
console.log(
  `package-lock.json ${locks.length}; with sass-embedded in the tree ${withSassEmbedded.size} ${JSON.stringify([...withSassEmbedded])}`,
);
console.log(`package.json ${manifests.length}; with overrides ${listed((f) => f.hasOverrides)}`);
console.log(`overrides naming sass / sass-embedded at any depth ${listed((f) => f.sassKey)}`);
console.log(
  `alias npm:sass-embedded@ in overrides ${listed((f) => f.aliasInOverrides)}; in dependencies ${listed((f) => f.aliasInDeps)}`,
);

// 2. GitHub.
if (process.env.NO_GITHUB) process.exit(0);
const gh = (args) =>
  JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 1 << 26 }));
const pause = () => new Promise((resume) => setTimeout(resume, 7000)); // code search: 10 requests a minute
const QUERY = '"sass-embedded" "overrides" filename:package.json';
console.log('\n## 2. GitHub code search (read-only), total_count');
for (const q of [
  '"sass-embedded" filename:package.json',
  QUERY,
  '"npm:sass-embedded" filename:package.json',
]) {
  console.log(
    `${q} => ${gh(['-X', 'GET', 'search/code', '-f', `q=${q}`, '-f', 'per_page=1']).total_count}`,
  );
  await pause();
}
const pages = Number(process.argv[2] ?? 3);
const items = [];
for (let page = 1; page <= pages; page++) {
  const found = gh([
    '-X',
    'GET',
    'search/code',
    '-f',
    `q=${QUERY}`,
    '-f',
    'per_page=100',
    '-f',
    `page=${page}`,
  ]);
  items.push(
    ...found.items.map((item) => ({
      repo: item.repository.full_name,
      path: item.path,
      sha: item.sha,
    })),
  );
  await pause();
}
const seen = new Set();
const rows = [];
for (const { repo, path, sha } of items) {
  if (seen.has(sha)) continue;
  seen.add(sha);
  try {
    const blob = gh([`repos/${repo}/git/blobs/${sha}`]);
    rows.push({
      repo,
      path,
      ...formsOf(JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8'))),
    });
  } catch {
    rows.push({ repo, path, unreadable: true });
  }
}
const count = (pick) => rows.filter(pick).length;
console.log(
  `\n## 2. ${QUERY}: first ${pages} pages of 100 in best-match order (NOT a random sample)`,
);
console.log(
  `results ${items.length}; distinct blobs ${rows.length}; parsed ${count((r) => !r.unreadable)}; with npm overrides ${count((r) => r.hasOverrides)}`,
);
console.log(
  `overrides naming sass / sass-embedded at any depth ${count((r) => r.sassKey)}; of them with sass-embedded in the manifest's dependencies ${count((r) => r.sassKey && r.sassEmbeddedInDeps)}`,
);
console.log(`F1 nested sass under sass-embedded ${count((r) => r.nestedSassUnderSassEmbedded)}`);
console.log(
  `F2 top-level sass, sass-embedded in dependencies ${count((r) => r.topLevelSass && r.sassEmbeddedInDeps)}; of them the alias npm:sass-embedded@ ${count((r) => r.topLevelSass && r.sassEmbeddedInDeps && r.aliasInOverrides)}`,
);
console.log(
  `alias npm:sass-embedded@ in overrides ${count((r) => r.aliasInOverrides)}; in dependencies ${count((r) => r.aliasInDeps)}`,
);
console.log('\nmanifests whose overrides name sass / sass-embedded, or with the alias:');
for (const r of rows.filter((row) => row.sassKey || row.aliasInOverrides || row.aliasInDeps)) {
  const { sass, 'sass-embedded': embedded } = r.rules ?? {};
  console.log(
    `  ${r.repo}/${r.path}: sass-embedded in deps ${r.sassEmbeddedInDeps}; overrides.sass ${JSON.stringify(sass)}; overrides["sass-embedded"] ${JSON.stringify(embedded)}${r.aliasInDeps ? '; alias in dependencies' : ''}`,
  );
}
