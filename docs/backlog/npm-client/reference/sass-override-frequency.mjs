// Probe, not a lane test: how often `package.json#overrides` names `sass` / `sass-embedded` beside sass-embedded.
// 1. this repository's tracked package-lock.json + package.json (the corpus of neighbouring audit tasks);
// 2. GitHub code search, read-only through `gh api` (needs `gh auth`): total counts, then the first PAGES pages of
//    100 in GitHub's best-match order — NOT a random sample; each blob fetched and parsed. NO_GITHUB=1: part 1 only.
// Run from the repo root: node docs/backlog/npm-client/reference/sass-override-frequency.mjs [PAGES=3]
// Output of 2027-01-01: sass-override-frequency.out
import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

/** The package a key names: `[parent>]name[@range]`. */
const keyName = (key) => {
  // As overrides.ts `keyParts`: a `>` of the range in `name@>=1` parts nothing.
  const [, child = key] = /^@?[^@>]+(?:@[^>\s|]+)?>(.+)$/.exec(key) ?? [];
  return /^@?[^@]+/.exec(child)?.[0];
};
/** Every rule whose key names one of `names`, at any depth: `outer > key: value`. */
const rulesNaming = (rules, names, above = '') =>
  Object.entries(rules ?? {}).flatMap(([key, below]) => [
    ...(names.includes(keyName(key)) ? [`${above}${key}: ${JSON.stringify(below)}`] : []),
    ...(below && typeof below === 'object' ? rulesNaming(below, names, `${above}${key} > `) : []),
  ]);
/** A rule for `sass` directly under a key naming `sass-embedded`, at any depth. */
const nestedPin = (rules) =>
  Object.entries(rules ?? {}).some(
    ([key, below]) =>
      below &&
      typeof below === 'object' &&
      ((keyName(key) === 'sass-embedded' &&
        Object.keys(below).some((child) => keyName(child) === 'sass')) ||
        nestedPin(below)),
  );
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
  return {
    hasOverrides: rules !== undefined,
    sassEmbeddedInDeps: 'sass-embedded' in deps,
    sassKey: names.some((name) => name === 'sass' || name === 'sass-embedded'),
    nestedSassUnderSassEmbedded: nestedPin(rules),
    topLevelSass: Object.keys(rules ?? {}).some((key) => keyName(key) === 'sass'),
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
// Code search: 10 requests a minute; up to 6 pages need no spacing.
const PAUSE = Number(process.argv[2] ?? 3) > 6 ? 7000 : 1000;
const pause = () => new Promise((resume) => setTimeout(resume, PAUSE));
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
const distinct = items.filter(({ sha }) => !seen.has(sha) && seen.add(sha));
const rows = [];
const read = async ({ repo, path, sha }) => {
  try {
    const { stdout } = await promisify(execFile)('gh', ['api', `repos/${repo}/git/blobs/${sha}`], {
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    });
    const text = Buffer.from(JSON.parse(stdout).content, 'base64').toString('utf8');
    return { repo, path, ...formsOf(JSON.parse(text)) };
  } catch {
    return { repo, path, unreadable: true };
  }
};
for (let at = 0; at < distinct.length; at += 6)
  rows.push(...(await Promise.all(distinct.slice(at, at + 6).map(read))));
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
  const found = rulesNaming(r.rules, ['sass', 'sass-embedded']);
  console.log(
    `  ${r.repo}/${r.path}: sass-embedded in deps ${r.sassEmbeddedInDeps}; rules ${found.join(', ') || '-'}${r.aliasInDeps ? '; alias in dependencies' : ''}`,
  );
}
