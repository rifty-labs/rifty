// A09: `git rm f` of a staged change of f into a link whose target text is f's bytes in HEAD;
// `git rm --cached s` of a submodule staged at another commit. Staged by the host's git (rifty's `add` does neither).
import { J, type Run, pair } from './h.mts';

type Pair = Awaited<ReturnType<typeof pair>>;
const line = (r: Pair, label: string, g: Run, x: Run) => {
  console.log(`\n== ${label}`);
  console.log(` git   ${g.status} ${J(g.stderr + g.stdout)}`);
  console.log(`   index: ${J(r.oracle(['ls-files', '-s']).stdout)} files: ${J(r.hostFiles())}`);
  console.log(` rifty ${x.status} ${J(x.stderr + x.stdout)}`);
  console.log(`   index: ${J(r.guestIndex())} files: ${J(r.files())}`);
};
{
  const r = await pair('a09', { base: true });
  r.write('f', 'target');
  r.oracle(['add', 'f']);
  r.oracle(['commit', '-qm', 'f']);
  r.remove('f');
  r.link('target', 'f');
  r.oracle(['add', 'f']);
  r.takeOver();
  console.log(
    `status -s: git ${J(r.oracle(['status', '-s']).stdout)} | rifty ${J((await r.rifty(['status', '-s'])).stdout)}`,
  );
  line(
    r,
    'rm f (f -> target staged, f held "target")',
    r.oracle(['rm', 'f']),
    await r.rifty(['rm', 'f']),
  );
}
{
  const r = await pair('a09', { base: true });
  r.write('f', 'target');
  r.oracle(['add', 'f']);
  r.oracle(['commit', '-qm', 'f']);
  r.remove('f');
  r.link('other', 'f');
  r.oracle(['add', 'f']);
  r.takeOver();
  line(r, 'control: rm f (f -> other staged)', r.oracle(['rm', 'f']), await r.rifty(['rm', 'f']));
}
{
  const r = await pair('a09', { base: true });
  r.write('f', 'target');
  await r.both(['add', 'f']);
  await r.both(['commit', '-qm', 'f']);
  r.remove('f');
  r.link('target', 'f');
  line(
    r,
    'add -A after f became a link to "target"',
    r.oracle(['add', '-A']),
    await r.rifty(['add', '-A']),
  );
}
{
  const r = await pair('a09', { base: true });
  r.link('target', 'f');
  r.oracle(['add', 'f']);
  r.oracle(['commit', '-qm', 'f']);
  r.remove('f');
  r.write('f', 'target');
  r.oracle(['add', 'f']);
  r.takeOver();
  line(
    r,
    'rm f (f held -> target, a file "target" staged)',
    r.oracle(['rm', 'f']),
    await r.rifty(['rm', 'f']),
  );
}
{
  const r = await pair('a09', { base: true });
  r.oracle(['update-index', '--add', '--cacheinfo', `160000,${'2'.repeat(40)},s`]);
  r.takeOver();
  r.write('s/x', 'x\n');
  line(
    r,
    'rm --cached s (submodule staged, none in HEAD)',
    r.oracle(['rm', '--cached', 's']),
    await r.rifty(['rm', '--cached', 's']),
  );
}
for (const staged of [true, false]) {
  const r = await pair('a09', { base: true });
  r.oracle(['update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},s`]);
  r.oracle(['commit', '-qm', 'sub']);
  if (staged) r.oracle(['update-index', '--cacheinfo', `160000,${'2'.repeat(40)},s`]);
  r.takeOver();
  r.write('s/x', 'x\n');
  const label = staged
    ? 'rm --cached s (submodule staged at another commit)'
    : 'control: rm --cached s (submodule as in HEAD)';
  line(r, label, r.oracle(['rm', '--cached', 's']), await r.rifty(['rm', '--cached', 's']));
}
