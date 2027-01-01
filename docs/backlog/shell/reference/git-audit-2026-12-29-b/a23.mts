// A23: committed `src/deep/a`; `src` replaced by a link to `other`, where `deep/a` holds the old side of the patch
// (or, `mismatch`, other text); `git apply p` of a deletion or an edit of `src/deep/a`, or of a new `src/deep/new`,
// the patch made by the host's git.
import { J, pair } from './h.mts';

async function run(
  name: string,
  content: string,
  kind: 'delete' | 'edit' | 'add',
  mismatch = false,
) {
  const r = await pair('a23');
  r.write('src/deep/a', content);
  r.write('keep', 'k\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  if (kind === 'delete') r.oracle(['rm', '-q', 'src/deep/a']);
  else {
    if (kind === 'add') r.write('src/deep/new', 'added\n');
    else r.write('src/deep/a', content.replace('old', 'new'));
    r.oracle(['add', '.']);
  }
  const patch = r.oracle(['diff', '--cached']).stdout;
  r.oracle(['reset', '-q', '--hard']);
  r.remove('src');
  r.write('other/deep/a', mismatch ? 'my untracked notes\n' : content);
  if (kind === 'edit') r.write('other/deep/other', 'sibling\n');
  r.link('other', 'src');
  r.write('p', patch);
  const g = r.oracle(['apply', 'p']);
  const x = await r.rifty(['apply', 'p']);
  const show = (f: Record<string, string>) =>
    J(Object.fromEntries(Object.entries(f).filter(([k]) => k !== 'p')));
  console.log(`\n== ${name}`);
  console.log(` git   ${g.status} ${J(g.stderr)} ${show(r.hostFiles())}`);
  console.log(` rifty ${x.status} ${J(x.stderr)} ${show(r.files())}`);
}
await run('deletion, CRLF text', 'old\r\n', 'delete');
await run('deletion, LF text', 'old\n', 'delete');
await run('edit, LF text', 'old\n', 'edit');
await run('deletion, other text behind the link', 'old\n', 'delete', true);
await run('edit, other text behind the link', 'old\n', 'edit', true);
await run('new file src/deep/new, other text in other/deep/a', 'old\n', 'add', true);
