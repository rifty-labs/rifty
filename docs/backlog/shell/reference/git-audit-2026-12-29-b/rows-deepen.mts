// The compat row `clone/fetch`: `fetch --deepen=50` of a clone of depth 1 (3 commits), by the form of `.git/shallow`.
// rifty from the host's `git http-backend`, the host's git from file://.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { J, served } from './h.mts';

const s = await served('rows-deepen');
for (const n of ['1', '2', '3']) {
  writeFileSync(join(s.home, 'up', 'f'), n);
  s.hostIn('up', ['add', '.']);
  s.hostIn('up', ['commit', '-qm', `c${n}`]);
}
const forms: [string, (id: string) => string][] = [
  ['as written', (id) => `${id}\n`],
  ['capitals', (id) => `${id.toUpperCase()}\n`],
  ['one capital', (id) => `${id.replace(/[a-f]/, (c) => c.toUpperCase())}\n`],
  ['CRLF', (id) => `${id}\r\n`],
  ['capitals, CRLF', (id) => `${id.toUpperCase()}\r\n`],
  ['no newline at the end', (id) => id],
  ['empty line after', (id) => `${id}\n\n`],
  ['empty line before', (id) => `\n${id}\n`],
  ['space after', (id) => `${id} \n`],
  ['tab after', (id) => `${id}\t\n`],
  ['space before', (id) => ` ${id}\n`],
  ['the line twice', (id) => `${id}\n${id}\n`],
  ['a second id, not here', (id) => `${id}\n${'1'.repeat(40)}\n`],
  ['empty file', () => ''],
];
for (const [i, [what, form]] of forms.entries()) {
  const dir = `/r${i}`;
  await s.rifty('/', ['clone', '-q', '--depth', '1', s.url, dir.slice(1)]);
  const id = s.read(`${dir}/.git/shallow`).trim();
  s.disk.writeFileSync(`${dir}/.git/shallow`, new TextEncoder().encode(form(id)));
  const x = await s.rifty(dir, ['fetch', '--deepen=50']);
  const xl = (await s.rifty(dir, ['log', '--format=%s'])).stdout.trim().split('\n').join(',');
  s.hostIn('.', ['clone', '-q', '--depth', '1', `file://${join(s.home, 'up')}`, `h${i}`]);
  const at = join(s.home, `h${i}/.git/shallow`);
  writeFileSync(at, form(readFileSync(at, 'utf8').trim()));
  const g = s.hostIn(`h${i}`, ['fetch', '-q', '--deepen=50']);
  const gl = s.hostIn(`h${i}`, ['log', '--format=%s']).stdout.trim().split('\n').join(',');
  const same = (g.status === 0) === (x.status === 0) && gl === xl;
  const say = (e: string) =>
    J(
      e
        .trim()
        .split('\n')[0]
        .replace(/[0-9a-f]{40}/gi, '<id>'),
    );
  console.log(
    `${same ? 'same' : 'DIFF'} | ${what} | git ${g.status} ${gl} ${say(g.stderr)} | rifty ${x.status} ${xl} ${say(x.stderr)}`,
  );
}
await s.close();
process.exit(0);
