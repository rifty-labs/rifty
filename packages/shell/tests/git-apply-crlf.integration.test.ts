import { beforeAll, expect, it } from 'vitest';
import { Repo, base, native, session } from './_host-git.ts';

beforeAll(() => {
  new Repo(base).mkdir('.').git('init', '-qb', 'main');
});

it.each([
  ['', 'one\r\ntwo\r\n', 'one\r\nchanged\r\n'],
  ['sub', 'one\r\ntwo\r\n', 'one\r\nchanged\r\n'],
  ['sub', 'one\n', 'two\rthree\n'],
])('keeps CR bytes inside patch lines from %j (%j)', async (cwd, before, after) => {
  const path = 'sub/a';
  const { git, rifty } = await session(
    (r) => {
      r.write(path, before).git('add', '.').write(path, after);
      const patch = native(r.dir, ['diff']).out;
      r.write(path, before).write('p', patch);
    },
    [['apply', cwd ? '../p' : 'p']],
    cwd,
  );
  expect(git.files).toContain(`${path} ${after}`);
  expect(rifty).toEqual(git);
});

const a = 'sub/a';
const old = 'one\r\ntwo\r\n';
const changed = 'one\r\nchanged\r\n';

function windowsPatch(r: Repo, path: string, kind: string) {
  if (kind !== 'add') r.write(path, 'one\ntwo\n').git('add', '.');
  if (kind === 'delete') r.rm(path);
  else r.write(path, kind === 'noLF' ? 'one\nchanged' : 'one\nchanged\n');
  if (kind === 'add') r.git('add', '.');
  const patch = native(r.dir, kind === 'add' ? ['diff', '--cached'] : ['diff']).out.replaceAll(
    '\n',
    '\r\n',
  );
  if (kind === 'add') r.rm(path);
  else r.write(path, kind === 'LF' ? 'one\ntwo\n' : old);
  r.write('p', patch);
}

for (const cwd of ['', 'sub']) {
  const input = cwd ? '../p' : 'p';
  it.each(['edit', 'LF', 'delete', 'add'])(`all-CRLF patch from /${cwd} %s`, async (kind) => {
    const { git, rifty } = await session((r) => windowsPatch(r, a, kind), [['apply', input]], cwd);
    if (kind === 'add') {
      // git also warns about trailing whitespace on the two new lines.
      expect(git.said[0]).toMatchObject({
        code: 0,
        err: expect.stringContaining('trailing whitespace'),
      });
      expect(rifty.said[0]).toMatchObject({ code: 0, out: '' });
      expect(rifty.files).toEqual(git.files);
      expect(rifty.index).toEqual(git.index);
    } else expect(rifty).toEqual(git);
    if (kind !== 'delete')
      expect(rifty.files).toContain(`${a} ${kind === 'LF' ? 'one\ntwo\n' : changed}`);
  });
  it.each([
    ['sub/a"b', 'edit', 'path'],
    ['sub/a\r', 'edit', 'path'],
    [a, 'noLF', 'no-newline'],
  ])(
    `refuses unsupported metadata without rewriting %j from /${cwd}`,
    async (path, kind, reason) => {
      const { git, rifty } = await session(
        (r) => windowsPatch(r, path, kind),
        [['apply', input]],
        cwd,
      );
      expect(git.said[0]).toMatchObject({ code: 0 });
      expect(git.files).toContain(`${path} ${kind === 'noLF' ? changed.slice(0, -1) : changed}`);
      expect(rifty.said[0]).toMatchObject({
        code: 128,
        err: expect.stringContaining(`git.apply.${reason}`),
      });
      expect(rifty.files).toContain(`${path} ${old}`);
      expect(rifty.index).toEqual(git.index);
    },
  );
}
it('filters a CRLF mode header outside cwd before reading the body', async () => {
  const { git, rifty } = await session(
    (r) => {
      r.write('outside', 'data\n').write(a, old).git('add', '.');
      r.write(
        'p',
        [
          'diff --git a/outside b/outside',
          'old mode 100644',
          'new mode 100755',
          '--- a/outside',
          '+++ b/outside',
          '@@ -1 +1 @@',
          '-data',
          '+new',
          'diff --git a/sub/a b/sub/a',
          '--- a/sub/a',
          '+++ b/sub/a',
          '@@ -1,2 +1,2 @@',
          ' one',
          '-two',
          '+changed',
          '',
        ].join('\r\n'),
      );
    },
    [['apply', '../p']],
    'sub',
  );
  expect(git.files).toContain(`${a} ${changed}`);
  expect(rifty).toEqual(git);
});

it.each(['diff', 'show'])('applies the CRLF patch printed by git %s', async (verb) => {
  const generated = await session(
    (r) => {
      r.write(a, old).git('add', '.').git('commit', '-qm', 'base').write(a, changed);
      if (verb === 'show') r.git('add', '.').git('commit', '-qm', 'edit');
    },
    [[verb]],
  );
  const result = generated.rifty.said[0] as { out: string };
  if (verb === 'show') {
    const full = await session((r) => r.write(a, old).write('p', result.out), [['apply', 'p']]);
    expect(full.git.files).toContain(`${a} ${changed}`);
    expect(full.rifty.said[0]).toMatchObject({
      code: 128,
      err: expect.stringContaining('git.apply.format'),
    });
    expect(full.rifty.files).toContain(`${a} ${old}`);
  }
  const patch = result.out.slice(result.out.indexOf('diff --git '));
  expect(patch).toContain(' one\r\n-two\r\n+changed\r\n');
  const { git, rifty } = await session((r) => r.write(a, old).write('p', patch), [['apply', 'p']]);
  expect(git.files).toContain(`${a} ${changed}`);
  expect(rifty).toEqual(git);
});
