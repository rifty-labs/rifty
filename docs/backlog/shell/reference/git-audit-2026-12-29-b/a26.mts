// A26: rifty `git clone --depth 1` of a 3-commit repository served by the host's `git http-backend`; the ID in
// .git/shallow upper-cased by hand (control: as written). Then, 3 rounds, the calls of @changesets/git 4.0.2
// getCommitsThatAddFiles: log --pretty=format:%h:%p, rev-parse --is-shallow-repository, fetch --deepen=50.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { J, served } from './h.mts';

for (const upper of [true, false]) {
  const s = await served('a26');
  for (const n of ['1', '2', '3']) {
    writeFileSync(join(s.home, 'up', 'f'), `${n}\n`);
    if (n === '1') writeFileSync(join(s.home, 'up', 'note.md'), 'note\n');
    s.hostIn('up', ['add', '.']);
    s.hostIn('up', ['commit', '-qm', `c${n}`]);
  }
  const c = await s.rifty('/', ['clone', '-q', '--depth', '1', s.url, 'r']);
  const written = s.read('/r/.git/shallow');
  if (upper)
    s.disk.writeFileSync('/r/.git/shallow', new TextEncoder().encode(written.toUpperCase()));
  console.log(
    `\n== .git/shallow ${upper ? 'upper-cased' : 'as written (control)'}; clone ${c.status}, written ${J(written)}`,
  );
  for (let round = 1; round <= 3; round++) {
    const log = await s.rifty('/r', [
      'log',
      '--diff-filter=AC',
      '--follow',
      '--max-count=1',
      '--pretty=format:%h:%p',
      'note.md',
    ]);
    const shallow = (await s.rifty('/r', ['rev-parse', '--is-shallow-repository'])).stdout.trim();
    const [sha, parent] = log.stdout.split(':');
    const again = Boolean(sha) && !parent && shallow === 'true';
    console.log(
      ` round ${round}: log ${log.status} ${J(log.stdout)} is-shallow ${shallow} -> ${again ? 'fetch --deepen=50, again' : 'stop'}`,
    );
    if (!again) break;
    const f = await s.rifty('/r', ['fetch', '--deepen=50']);
    const seen = (await s.rifty('/r', ['log', '--format=%s'])).stdout.trim().split('\n').join(',');
    console.log(
      `   fetch --deepen=50 ${f.status} ${J(f.stderr.trim())} shallow ${J(s.read('/r/.git/shallow'))} commits ${seen}`,
    );
  }
  // The host's git, same steps, from file://.
  s.hostIn('.', ['clone', '-q', '--depth', '1', `file://${join(s.home, 'up')}`, 'h']);
  const at = join(s.home, 'h/.git/shallow');
  if (upper) writeFileSync(at, readFileSync(at, 'utf8').toUpperCase());
  const before = s.hostIn('h', [
    'log',
    '--diff-filter=AC',
    '--follow',
    '--max-count=1',
    '--pretty=format:%h:%p',
    'note.md',
  ]);
  const f = s.hostIn('h', ['fetch', '-q', '--deepen=50']);
  const log = s.hostIn('h', [
    'log',
    '--diff-filter=AC',
    '--follow',
    '--max-count=1',
    '--pretty=format:%h:%p',
    'note.md',
  ]);
  const shallow = s.hostIn('h', ['rev-parse', '--is-shallow-repository']).stdout.trim();
  console.log(
    ` git: log ${J(before.stdout)}; fetch --deepen=50 ${f.status} ${J(f.stderr.trim())}; log ${J(log.stdout)} is-shallow ${shallow}`,
  );
  await s.close();
}
process.exit(0);
