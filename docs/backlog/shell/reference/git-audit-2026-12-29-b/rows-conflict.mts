// The compat rows `status` and `revert <commit>`: every kind of conflict on `n` another git can leave in the index
// (stages by the host's `update-index --index-info`, stage 2 = HEAD) × what is on the disk. `status --porcelain`; then
// rifty's `revert HEAD`, where HEAD changes `f`: does it write `f` before it refuses? git refuses each, nothing written.
import { spawnSync } from 'node:child_process';
import { J, pair } from './h.mts';

const TEXT = { 1: 'base\n', 2: 'ours\n', 3: 'theirs\n' } as const;
type Stage = keyof typeof TEXT;
const KINDS: [string, Stage[]][] = [
  ['DD', [1]],
  ['AU', [2]],
  ['UA', [3]],
  ['UD', [1, 2]],
  ['DU', [1, 3]],
  ['AA', [2, 3]],
  ['UU', [1, 2, 3]],
];
const shown = new Map<string, number>();
for (const [kind, stages] of KINDS)
  for (const unchanged of stages.length === 2 && stages[0] === 1 ? [false, true] : [false]) {
    // `unchanged`: both stages hold one text, as after a rename against a deletion.
    const text = (s: Stage) => (unchanged ? TEXT[1] : TEXT[s]);
    const disks: [string, string | null][] = stages
      .slice(unchanged ? 1 : 0)
      .map((s) => [unchanged ? 'both stages' : `stage ${s}`, text(s)]);
    for (const [where, content] of [
      ...disks,
      ['other text', '<<<\n'],
      ['no file', null],
    ] as const) {
      const r = await pair('rows-conflict');
      r.write('f', 'v1\n');
      if (stages.includes(2)) r.write('n', text(2));
      r.oracle(['add', '.']);
      r.oracle(['commit', '-qm', 'base']);
      r.write('f', 'v2\n');
      r.oracle(['commit', '-qam', 'change f']);
      const lines = stages.map((s) => {
        r.write('tmp', text(s));
        return `100644 ${r.oracle(['hash-object', '-w', 'tmp']).stdout.trim()} ${s}\tn\n`;
      });
      r.remove('tmp');
      const zero = `0 ${'0'.repeat(40)}\tn\n`;
      spawnSync('git', ['update-index', '--index-info'], {
        cwd: r.cwd,
        input: [zero, ...lines].join(''),
      });
      if (content !== null) r.write('n', content);
      else if (stages.includes(2)) r.remove('n');
      r.takeOver();
      const git = r.oracle(['status', '--porcelain']).stdout;
      const rifty = (await r.rifty(['status', '--porcelain'])).stdout;
      const before = r.oracle(['revert', '--no-edit', 'HEAD']);
      const x = await r.rifty(['revert', 'HEAD']);
      const wrote = r.files().f !== 'v2\n';
      const lowest = stages[0] === 2 || (kind === 'UD' && unchanged) ? 'as HEAD' : 'not as HEAD';
      const key = `lowest stage ${lowest}: revert ${wrote ? 'writes f, then refuses' : 'refuses first'}`;
      shown.set(key, (shown.get(key) ?? 0) + 1);
      console.log(
        `${kind}${unchanged ? ' one text' : ''} | disk ${where} | status git ${J(git)} rifty ${J(rifty)} | revert git ${before.status}, f ${J(r.hostFiles().f)}; rifty ${x.status}, f ${J(r.files().f)}`,
      );
    }
  }
console.log();
for (const [key, n] of shown) console.log(`${key}: ${n}`);
