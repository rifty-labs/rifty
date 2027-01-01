// The compat row `diff`: an operand without `--`. Every directory of {tracked, tracked and deleted, untracked, ignored,
// an empty folder}, and files and links of each kind; `git diff --name-only <operand>`.
import { J, pair } from './h.mts';

const r = await pair('rows-diff');
const KINDS = ['tracked', 'deleted', 'untracked', 'ignored', 'folder'] as const;
const dirs = Array.from({ length: 2 ** KINDS.length }, (_, bits) =>
  KINDS.filter((_, i) => bits & (1 << i)),
);
const name = (kinds: readonly string[]) =>
  `d-${kinds.map((k) => k.slice(0, 2)).join('-') || 'empty'}`;
r.write('.gitignore', '*.log\n');
for (const f of ['same', 'edited', 'gone', 'uncached', 'kept.log']) r.write(f, '1\n');
r.link('same', 'link');
for (const kinds of dirs)
  for (const k of ['tracked', 'deleted'])
    if (kinds.includes(k as 'tracked')) r.write(`${name(kinds)}/${k}`, '1\n');
await r.both(['add', '.']);
r.oracle(['add', '-f', 'kept.log']);
await r.rifty(['add', '-f', 'kept.log']);
await r.both(['commit', '-qm', 'base']);
r.write('edited', '2\n');
r.remove('gone');
await r.both(['rm', '--cached', 'uncached']);
r.write('new', '1\n');
r.write('ignored.log', '1\n');
r.link('same', 'new-link');
r.link('same', 'link.log');
for (const kinds of dirs) {
  const d = name(kinds);
  // Leaves the directory itself.
  r.write(`${d}/x`, '');
  r.remove(`${d}/x`);
  if (kinds.includes('deleted')) r.remove(`${d}/deleted`);
  if (kinds.includes('untracked')) r.write(`${d}/new`, '1\n');
  if (kinds.includes('ignored')) r.write(`${d}/a.log`, '1\n');
  if (kinds.includes('folder')) {
    r.write(`${d}/sub/x`, '');
    r.remove(`${d}/sub/x`);
  }
}
const row = async (what: string, operand: string) => {
  const g = r.oracle(['diff', '--name-only', operand]);
  const x = await r.rifty(['diff', '--name-only', operand]);
  const same = g.status === x.status && g.stdout === x.stdout;
  const say = (o: typeof g) => `${o.status} ${J(o.stdout)}`;
  console.log(`${same ? 'same' : 'DIFF'} | ${what} | git ${say(g)} | rifty ${say(x)}`);
};
console.log('\n== a directory with');
for (const kinds of dirs) await row(kinds.join(', ') || 'nothing', name(kinds));
console.log('\n== a file or a link');
for (const [what, operand] of [
  ['tracked', 'same'],
  ['tracked, edited', 'edited'],
  ['tracked, deleted', 'gone'],
  ['tracked, an ignored name', 'kept.log'],
  ['rm --cached, still there', 'uncached'],
  ['untracked', 'new'],
  ['ignored', 'ignored.log'],
  ['never there', 'nothing'],
  ['tracked link', 'link'],
  ['untracked link', 'new-link'],
  ['ignored link', 'link.log'],
] as const)
  await row(what, operand);
