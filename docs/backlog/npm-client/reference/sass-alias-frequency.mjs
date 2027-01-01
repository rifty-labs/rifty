// Probe, not a lane test: where `"sass": "npm:sass-embedded@…"` sits in public package.json, and whether
// `sass-embedded` is beside it. GitHub code search, read-only through `gh api` (needs `gh auth`), as
// sass-override-frequency.mjs: `"npm:sass-embedded" filename:package.json` has under 100 results, so every one is
// fetched and parsed — all GitHub's index has for the query, not a sample; the index and its total_count are
// approximate and cover default branches only; a rerun may differ.
// Run: node docs/backlog/npm-client/reference/sass-alias-frequency.mjs
// Output of 2027-01-01: sass-alias-frequency.out
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const gh = (args) =>
  JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 1 << 26 }));
const ALIAS = /^npm:sass-embedded@/;
const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
/** `[parent>]name[@range]` → name, as overrides.ts `keyParts`. */
const keyName = (key) => {
  const [, child = key] = /^@?[^@>]+(?:@[^>\s|]+)?>(.+)$/.exec(key) ?? [];
  return /^@?[^@]+/.exec(child)?.[0];
};
/** Rules whose value is the alias: `{ path, key }`; `path` = keys above. */
const aliasRules = (rules, above = []) =>
  Object.entries(rules ?? {}).flatMap(([key, below]) =>
    typeof below === 'string'
      ? ALIAS.test(below)
        ? [{ path: above, key, value: below }]
        : []
      : below && typeof below === 'object'
        ? [
            ...(typeof below['.'] === 'string' && ALIAS.test(below['.'])
              ? [{ path: above, key, value: below['.'] }]
              : []),
            ...aliasRules(below, [...above, key]),
          ]
        : [],
  );

const QUERY = '"npm:sass-embedded" filename:package.json';
const first = gh(['-X', 'GET', 'search/code', '-f', `q=${QUERY}`, '-f', 'per_page=100']);
console.log(`${QUERY} => total_count ${first.total_count}, returned ${first.items.length}`);
const seen = new Set();
const items = first.items
  .map((i) => ({ repo: i.repository.full_name, fork: i.repository.fork, path: i.path, sha: i.sha }))
  .filter(({ sha }) => !seen.has(sha) && seen.add(sha));
const read = async (item) => {
  try {
    const { stdout } = await promisify(execFile)(
      'gh',
      ['api', `repos/${item.repo}/git/blobs/${item.sha}`],
      { encoding: 'utf8', maxBuffer: 1 << 26 },
    );
    return {
      ...item,
      manifest: JSON.parse(Buffer.from(JSON.parse(stdout).content, 'base64').toString('utf8')),
    };
  } catch (error) {
    return { ...item, unreadable: String(error.message).split('\n')[0] };
  }
};
const rows = [];
for (let at = 0; at < items.length; at += 6)
  rows.push(...(await Promise.all(items.slice(at, at + 6).map(read))));

const classified = rows.map((row) => {
  if (row.unreadable) return { ...row, where: ['unreadable'] };
  const m = row.manifest;
  const where = [];
  for (const field of FIELDS)
    for (const [name, value] of Object.entries(m[field] ?? {}))
      if (typeof value === 'string' && ALIAS.test(value)) where.push(`${field}:${name}`);
  for (const r of aliasRules(m.overrides)) where.push(`overrides:${[...r.path, r.key].join('>')}`);
  for (const r of aliasRules(m.resolutions))
    where.push(`resolutions:${[...r.path, r.key].join('>')}`);
  for (const r of aliasRules(m.pnpm?.overrides))
    where.push(`pnpm.overrides:${[...r.path, r.key].join('>')}`);
  const beside = FIELDS.some((field) => m[field] && 'sass-embedded' in m[field]);
  return { ...row, where, beside };
});

/** The alias keyed `sass` (a dependency named sass, or an override whose last key names sass). */
const sassKeyed = (w) => {
  const [field, path] = w.split(/:(.*)/);
  if (FIELDS.includes(field)) return path === 'sass';
  const last = path?.split('>').pop();
  return last !== undefined && keyName(last) === 'sass';
};
const buckets = new Map();
for (const row of classified) {
  const kinds =
    row.where.length === 0
      ? ['no alias value (text only)']
      : row.where.map((w) => {
          const field = w.split(':')[0];
          const nested = field.startsWith('overrides') && w.includes('>') ? ' (nested)' : '';
          return `${field}${nested} ${sassKeyed(w) ? 'keyed sass' : `keyed ${w.split(':')[1]}`}`;
        });
  for (const kind of new Set(kinds)) {
    const key = `${kind}; sass-embedded beside: ${row.beside ? 'yes' : 'no'}`;
    buckets.set(key, [...(buckets.get(key) ?? []), row]);
  }
}
console.log(
  `distinct blobs ${rows.length}; unreadable ${rows.filter((r) => r.unreadable).length}; in forks ${rows.filter((r) => r.fork).length}; distinct repos ${new Set(rows.map((r) => r.repo)).size}`,
);
console.log(
  '\n## by place of the alias × sass-embedded beside (a manifest may count in several rows)',
);
for (const [key, list] of [...buckets].sort())
  console.log(`${String(list.length).padStart(3)}  ${key}`);
const count = (pick) => classified.filter(pick).length;
const anySass = (r, fields) =>
  r.where.some((w) => fields.some((f) => w.startsWith(`${f}:`)) && sassKeyed(w));
console.log('\n## the alias keyed `sass`, manifests');
console.log(
  `npm dependency fields (dependencies/devDependencies/optional/peer): beside ${count((r) => r.beside && anySass(r, FIELDS))}, alone ${count((r) => !r.beside && anySass(r, FIELDS))}`,
);
console.log(
  `npm overrides (any depth): beside ${count((r) => r.beside && anySass(r, ['overrides']))}, alone ${count((r) => !r.beside && anySass(r, ['overrides']))}`,
);
console.log(
  `yarn resolutions / pnpm.overrides (not npm's): ${count((r) => anySass(r, ['resolutions', 'pnpm.overrides']))}`,
);
console.log('\n## every manifest');
for (const r of classified)
  console.log(
    `  ${r.repo}/${r.path}${r.fork ? ' [fork]' : ''}: ${r.where.join(', ') || '-'}; sass-embedded beside ${r.beside}${r.manifest?.packageManager ? `; packageManager ${r.manifest.packageManager}` : ''}`,
  );
