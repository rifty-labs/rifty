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
