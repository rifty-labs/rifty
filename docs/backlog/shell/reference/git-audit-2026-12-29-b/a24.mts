// A24: `git diff … <dir>` without `--` after the last tracked file under <dir> went from the index or the disk.
// Below the control: other paths on the disk that are neither tracked nor shown by `status`.
import { J, pair } from './h.mts';

type R = Awaited<ReturnType<typeof pair>>;
const cases: [string, (r: R) => Promise<void>, string[][]][] = [
  [
    'rm --cached src/f.js, then the file deleted; src/ stays, empty',
    async (r) => {
      await r.both(['rm', '--cached', 'src/f.js']);
      r.remove('src/f.js');
    },
    [
      ['diff', '--cached', '--name-only', 'src'],
      ['diff', '--cached', '--name-only', '--', 'src'],
      ['diff', '--cached', '--stat', 'src'],
      ['status', '--porcelain', 'src'],
    ],
  ],
  [
    'plain rm src/f.js (not staged); src/ stays, empty',
    async (r) => r.remove('src/f.js'),
    [
      ['diff', '--name-only', 'src'],
      ['diff', '--name-only', '--', 'src'],
    ],
  ],
  [
    'git rm src/f.js (git removes src/ too)',
    async (r) => {
      await r.both(['rm', 'src/f.js']);
    },
    [
      ['diff', '--cached', '--name-only', 'src'],
      ['diff', '--cached', '--name-only', '--', 'src'],
    ],
  ],
  [
    'control: git rm src/f.js, an untracked src/note.txt keeps src/',
    async (r) => {
      r.write('src/note.txt', 'x\n');
      await r.both(['rm', 'src/f.js']);
    },
    [['diff', '--cached', '--name-only', 'src']],
  ],
  [
    'never/, empty, without a tracked file ever',
    async (r) => {
      r.write('never/x', 'x\n');
      r.remove('never/x');
    },
    [['diff', '--name-only', 'never']],
  ],
  [
    'rm src/f.js (not staged), an ignored src/a.log keeps src/',
    async (r) => {
      r.write('.gitignore', '*.log\n');
      r.write('src/a.log', 'x\n');
      r.remove('src/f.js');
    },
    [
      ['diff', '--name-only', 'src'],
      ['diff', '--name-only', 'src/a.log'],
    ],
  ],
];
for (const [label, act, lines] of cases) {
  const r = await pair('a24');
  r.write('src/f.js', '1\n');
  r.write('top.js', '1\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  await act(r);
  console.log(
    `\n== ${label}; src/ on disk: git ${J(r.hostFiles()['src/'] ?? '<absent>')}, rifty ${J(r.files()['src/'] ?? '<absent>')}`,
  );
  for (const args of lines) {
    const g = r.oracle(args);
    const x = await r.rifty(args);
    const same = g.status === x.status && g.stdout === x.stdout;
    console.log(` $ git ${args.join(' ')}  ${same ? 'SAME' : 'DIFF'}`);
    console.log(`   git   ${g.status} ${J(g.stdout)} ${J(g.stderr.trim().split('\n')[0])}`);
    console.log(`   rifty ${x.status} ${J(x.stdout)} ${J(x.stderr.trim().split('\n')[0])}`);
  }
}
