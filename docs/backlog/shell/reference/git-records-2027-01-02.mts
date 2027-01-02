// Records of 2027-01-02: verbs over an unmerged index (`git-unmerged-index-refusal-text`), `remote -v` with
// `pushurl` (`git-config-isomorphic-readers`), a refusing `pre-merge-commit` (`git-hooks-do-not-run`) and the
// `git apply` rows of `git-apply-slash-at-name-end`, `git-apply-date-in-name`, `git-apply-new-file-time`.
// rifty's shell `git` on Memory VFS beside the host's git, same steps.
// From the repository root, with TMPDIR set: pnpm exec tsx docs/backlog/shell/reference/git-records-2027-01-02.mts
import { chmodSync, readFileSync } from 'node:fs';
import { J, type Run, pair } from './git-audit-2026-12-29-b/h.mts';

/** The host's message editor: keeps the message, as rifty, which opens none. */
const NO_EDITOR = { GIT_EDITOR: 'true' };

const both = (label: string, g: Run, x: Run, gf?: object, xf?: object) =>
  console.log(
    `${label}\n  git   ${g.status} ${J(g.stdout)} ${J(g.stderr)}${gf ? ` ${J(gf)}` : ''}\n  rifty ${x.status} ${J(x.stdout)} ${J(x.stderr)}${xf ? ` ${J(xf)}` : ''}`,
  );

console.log(
  "\n== over an unmerged index (AA n, the host's `stash pop`, copied into rifty); side adds s",
);
for (const args of [
  ['revert', 'HEAD'],
  ['cherry-pick', 'side'],
  ['merge', 'side'],
  ['merge', '--no-ff', 'side'],
  ['commit', '-m', 'x'],
]) {
  const r = await pair('unmerged');
  r.write('f', 'v1\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  await r.both(['checkout', '-b', 'side']);
  r.write('s', 's\n');
  await r.both(['add', 's']);
  await r.both(['commit', '-qm', 'side adds s']);
  await r.both(['checkout', 'main']);
  r.write('n', 'stashed\n');
  await r.both(['add', 'n']);
  await r.both(['stash']);
  r.write('n', 'committed\n');
  await r.both(['add', 'n']);
  await r.both(['commit', '-qm', 'n added']);
  r.write('f', 'v2\n');
  await r.both(['commit', '-qam', 'change f']);
  r.oracle(['stash', 'pop']);
  r.disk.writeFileSync('/r/.git/index', readFileSync(`${r.cwd}/.git/index`));
  r.disk.writeFileSync('/r/n', readFileSync(`${r.cwd}/n`));
  const g = r.oracle(args, NO_EDITOR);
  const x = await r.rifty(args);
  const gs = r.oracle(['status', '--porcelain']).stdout;
  const xs = (await r.rifty(['status', '--porcelain'])).stdout;
  both(args.join(' '), g, x, { status: gs }, { status: xs });
}

console.log('\n== remote -v, one pushurl');
{
  const r = await pair('pushurl');
  await r.both(['remote', 'add', 'origin', 'https://example.test/a.git']);
  await r.both(['config', 'remote.origin.pushurl', 'https://example.test/b.git']);
  both('remote -v', r.oracle(['remote', '-v']), await r.rifty(['remote', '-v']));
}

console.log('\n== merge with a pre-merge-commit that exits 1');
{
  const r = await pair('pre-merge-commit');
  r.write('a', 'a\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  await r.both(['checkout', '-b', 'side']);
  r.write('b', 'b\n');
  await r.both(['add', 'b']);
  await r.both(['commit', '-qm', 'side']);
  await r.both(['checkout', 'main']);
  r.write('c', 'c\n');
  await r.both(['add', 'c']);
  await r.both(['commit', '-qm', 'main']);
  r.write('.git/hooks/pre-merge-commit', '#!/bin/sh\necho hook-ran >&2\nexit 1\n');
  chmodSync(`${r.cwd}/.git/hooks/pre-merge-commit`, 0o755);
  r.disk.chmodSync('/r/.git/hooks/pre-merge-commit', 0o755);
  const g = r.oracle(['merge', 'side'], NO_EDITOR);
  const x = await r.rifty(['merge', 'side']);
  const gl = r.oracle(['log', '--format=%s', '-1']).stdout;
  const xl = (await r.rifty(['log', '--format=%s', '-1'])).stdout;
  both('merge side', g, x, { head: gl }, { head: xl });
}

const apply = async (
  label: string,
  files: Record<string, string>,
  patch: string,
  pre: string[] = [],
) => {
  const r = await pair('apply');
  for (const [n, c] of Object.entries(files)) r.write(n, c);
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  r.write('p.patch', patch);
  const at = pre.length ? '../p.patch' : 'p.patch';
  const g = r.oracle([...pre, 'apply', at]);
  const x = await r.rifty([...pre, 'apply', at]);
  const { 'p.patch': _g, ...gf } = r.hostFiles();
  const { 'p.patch': _x, ...xf } = r.files();
  both(label, g, x, gf, xf);
};

console.log('\n== apply: a slash at the end of a name (files f, dir/f)');
const FD = { f: 'a\n', 'dir/f': 'a\n' };
const EDIT = '@@ -1 +1 @@\n-a\n+b\n';
await apply('`--- a/f/`, `+++ b/f`', FD, `--- a/f/\n+++ b/f\n${EDIT}`);
await apply('`--- a/f`, `+++ b/f/`', FD, `--- a/f\n+++ b/f/\n${EDIT}`);
await apply(
  '`diff --git a/f/ b/f/`, `--- a/f`, `+++ b/f`',
  FD,
  `diff --git a/f/ b/f/\n--- a/f\n+++ b/f\n${EDIT}`,
);
await apply(
  'f/ everywhere, `git -C dir apply`',
  FD,
  `diff --git a/f/ b/f/\n--- a/f/\n+++ b/f/\n${EDIT}`,
  ['-C', 'dir'],
);
await apply(
  '`d//f`, new file mode',
  FD,
  'diff --git a/d//f b/d//f\nnew file mode 100644\n--- /dev/null\n+++ b/d//f\n@@ -0,0 +1 @@\n+hi\n',
);
await apply(
  '`dir//f`, deleted file mode',
  FD,
  'diff --git a/dir//f b/dir//f\ndeleted file mode 100644\n--- a/dir//f\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n',
);

console.log('\n== apply: a date in the name, `log 2026-01-01.txt`');
{
  const r = await pair('date');
  const name = 'log 2026-01-01.txt';
  r.write(name, 'a\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  r.write(name, 'b\n');
  const g = r.oracle(['diff']).stdout;
  const x = (await r.rifty(['diff'])).stdout;
  const names = (p: string) => p.split('\n').filter((l) => /^(---|\+\+\+) /.test(l));
  console.log(`names of \`git diff\`\n  git   ${J(names(g))}\n  rifty ${J(names(x))}`);
  const bare = (p: string) =>
    p
      .split('\n')
      .filter((l) => !/^(diff --git|index )/.test(l))
      .join('\n');
  for (const [label, p] of [
    ["git's diff", g],
    ["rifty's diff", x],
    ["git's diff without `diff --git`", bare(g)],
    ["rifty's diff without `diff --git`", bare(x)],
  ] as const) {
    r.write('p.patch', p);
    r.write(name, 'a\n');
    both(`apply ${label}`, r.oracle(['apply', 'p.patch']), await r.rifty(['apply', 'p.patch']));
  }
}

console.log('\n== apply: `@@ -0,0 +1 @@`, `+hi`, of a diff -u');
const T0 = '1970-01-01 00:00:00.000000000 +0000';
const T1 = '2026-01-01 00:00:00.000000000 +0000';
const TN = '2026-01-02 00:00:00.000000000 +0000';
for (const [label, files, old] of [
  ['n there, empty; old time 2026', { n: '' }, `--- a/n\t${T1}`],
  ['n there, one line; old time 2026', { n: 'x\n' }, `--- a/n\t${T1}`],
  ['n there, empty; old time 0', { n: '' }, `--- a/n\t${T0}`],
  ['n there, one line; old time 0', { n: 'x\n' }, `--- a/n\t${T0}`],
  ['no n; no time on either line', { f: 'a\n' }, '--- a/n'],
] as const) {
  const plus = old.includes('\t') ? `+++ b/n\t${TN}` : '+++ b/n';
  await apply(label, files, `${old}\n${plus}\n@@ -0,0 +1 @@\n+hi\n`);
}
