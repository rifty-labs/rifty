import type { FsSync } from '@riftydev/vfs';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { applyRecoveryFsOperation } from './host-fs-recovery.ts';
import { validateActivationState } from './internal/toolchain-input.ts';
import type { FsOperation, ToolchainActivationState, ToolchainRecoveryTimes } from './protocol.ts';
import { handleWorkerFsRequest } from './worker-fs-rpc.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const base: ToolchainActivationState = {
  cwd: '/p',
  bindings: [],
  vfsBackend: 'memory',
  files: [{ path: '/p/x/cli.js', data: enc('A') }],
  directories: ['/p', '/p/x', '/p/node_modules', '/p/node_modules/.bin'],
  links: [
    { path: '/p/node_modules/.bin/x', target: '../../x/cli.js' },
    { path: '/p/lx', target: 'x' },
  ],
  modes: { '/p/x/cli.js': 0o755 },
};

function realmOf(state: ToolchainActivationState): FsSync {
  const realm = linkView(new MemoryFsSync());
  for (const dir of state.directories ?? []) realm.mkdirSync(dir, { recursive: true });
  for (const file of state.files) realm.writeFileSync(file.path, file.data);
  for (const link of state.links ?? []) realm.symlinkSync(link.target, link.path);
  return realm;
}

/** The host's operation as the realm did it, then recorded. */
async function record(
  state: ToolchainActivationState,
  op: FsOperation,
  realm: FsSync,
): Promise<ToolchainActivationState> {
  const result = await handleWorkerFsRequest(
    { ...op, id: 1 },
    { fs: realm, invalidate: () => {}, changes: true },
  );
  if (!result.ok) throw new Error(result.error.message);
  return applyRecoveryFsOperation(state, op, result.changed) as ToolchainActivationState;
}

const text = (state: ToolchainActivationState) =>
  Object.fromEntries(state.files.map((f) => [f.path, new TextDecoder().decode(f.data)]));

describe('recovery image: links and modes follow host fs operations (ADR-0596)', () => {
  it('a write through a link lands on its target; the link stays', async () => {
    const next = await record(
      base,
      {
        op: 'writeFile',
        path: '/p/node_modules/.bin/x',
        data: enc('B'),
      },
      realmOf(base),
    );
    expect(next.files.map((f) => [f.path, new TextDecoder().decode(f.data)])).toEqual([
      ['/p/x/cli.js', 'B'],
    ]);
    expect(next.links?.map((l) => l.path)).toEqual(['/p/lx', '/p/node_modules/.bin/x']);
    expect(next.modes).toEqual({ '/p/x/cli.js': 0o755 });
  });

  it('rm of a link removes the link, not its target; rm of a tree drops links and modes under it', async () => {
    const one = await record(base, { op: 'rm', path: '/p/lx' }, realmOf(base));
    expect(one.links?.map((l) => l.path)).toEqual(['/p/node_modules/.bin/x']);
    expect(one.files.length).toBe(1);
    const tree = await record(
      base,
      { op: 'rm', path: '/p/x', options: { recursive: true } },
      realmOf(base),
    );
    expect(tree.files).toEqual([]);
    expect(tree.modes).toEqual({});
  });

  it('rename moves links and modes; a path through a dir link is the real one', async () => {
    const next = await record(
      base,
      {
        op: 'rename',
        sourcePath: '/p/lx/cli.js',
        targetPath: '/p/x/run.js',
      },
      realmOf(base),
    );
    expect(next.files.map((f) => f.path)).toEqual(['/p/x/run.js']);
    expect(next.modes).toEqual({ '/p/x/run.js': 0o755 });
    const moved = await record(
      base,
      {
        op: 'rename',
        sourcePath: '/p/node_modules',
        targetPath: '/p/nm',
      },
      realmOf(base),
    );
    expect(moved.links?.map((l) => l.path)).toEqual(['/p/lx', '/p/nm/.bin/x']);
  });

  const data = enc('B');
  it.each<FsOperation>([
    { op: 'writeFile', path: '/p/x/cli.js', data },
    { op: 'writeFile', path: '/p/node_modules/.bin/x', data },
    { op: 'writeFile', path: '/p/lx/new.js', data },
    { op: 'writeFile', path: '/p/new/dir/a.js', data },
    { op: 'mkdir', path: '/p/lx/a/b', options: { recursive: true } },
    { op: 'mkdir', path: '/p/x', options: { recursive: true } },
    { op: 'rm', path: '/p/lx/cli.js' },
    { op: 'rm', path: '/p/lx' },
    { op: 'rm', path: '/p/x/none.js', options: { force: true } },
    { op: 'rename', sourcePath: '/p/lx/cli.js', targetPath: '/p/node_modules/b.js' },
    { op: 'rename', sourcePath: '/p/x', targetPath: '/p/node_modules/x' },
    { op: 'rename', sourcePath: '/p/lx', targetPath: '/p/x/lx' },
  ])('times stay the disk’s: %o', async (op) => {
    const realm = realmOf(base);
    const paths = [base.files, base.links ?? []].flat().map(({ path }) => path);
    paths.push(...(base.directories ?? []));
    paths.forEach((path, i) => realm.lutimesSync(path, 1000 + i, 2000 + i));
    const onDisk = (image: ToolchainActivationState): ToolchainRecoveryTimes =>
      Object.fromEntries(
        [...image.files, ...(image.links ?? [])]
          .map(({ path }) => path)
          .concat(image.directories ?? [])
          .map((path) => [
            path,
            [realm.lstatSync(path).atime ?? 0, realm.lstatSync(path).mtime ?? 0],
          ]),
      );
    const before = { ...base, times: onDisk(base) };
    const after = await record(before, op, realm);
    expect(after.times).toEqual(onDisk(after));
  });

  it('a link target with `..` after a link in it resolves as the realm walks it', async () => {
    // /p/t -> lx/../f: lx is a link to x/sub, so its `..` is /p/x, not /p.
    const state: ToolchainActivationState = {
      ...base,
      directories: [...(base.directories ?? []), '/p/x/sub'],
      links: [
        { path: '/p/lx', target: 'x/sub' },
        { path: '/p/t', target: 'lx/../f' },
      ],
    };
    const realm = realmOf(state);
    const op = { op: 'writeFile', path: '/p/t', data: enc('W') } as const;
    const next = await record(state, op, realm);
    const written = next.files.find((file) => new TextDecoder().decode(file.data) === 'W')?.path;
    expect(written).toBe(realm.realpathSync('/p/t'));
  });

  // A forced Stop starts from this image: what the page was told is written must be in it, and
  // nothing else changed by it, whatever the program did to the tree meanwhile.
  describe('a program changed the tree since', () => {
    it('a file is a directory now', async () => {
      const realm = realmOf(base);
      realm.rmSync('/p/x/cli.js', {});
      realm.mkdirSync('/p/x/cli.js', { recursive: true });
      const op = { op: 'writeFile', path: '/p/x/cli.js/new', data: enc('W') } as const;
      const next = await record(base, op, realm);
      expect(text(next)).toEqual({ '/p/x/cli.js/new': 'W' });
      expect(next.modes).toEqual({});
      expect(text(next)).toEqual(text(validateActivationState(next, 'image')));
    });

    it('a directory is a file now', async () => {
      const realm = realmOf(base);
      realm.rmSync('/p/x', { recursive: true });
      const next = await record(base, { op: 'writeFile', path: '/p/x', data: enc('W') }, realm);
      expect(text(next)).toEqual({ '/p/x': 'W' });
      expect(next.directories).not.toContain('/p/x');
    });

    it('a link leads elsewhere now', async () => {
      const realm = realmOf(base);
      realm.rmSync('/p/lx', {});
      realm.mkdirSync('/p/y', {});
      realm.symlinkSync('y', '/p/lx');
      const op = { op: 'writeFile', path: '/p/lx/cli.js', data: enc('W') } as const;
      const next = await record(base, op, realm);
      expect(text(next)).toEqual({ '/p/x/cli.js': 'A', '/p/y/cli.js': 'W' });
    });

    it('a link is a directory now', async () => {
      const realm = realmOf(base);
      realm.rmSync('/p/lx', {});
      realm.mkdirSync('/p/lx', {});
      const op = { op: 'writeFile', path: '/p/lx/cli.js', data: enc('W') } as const;
      const next = await record(base, op, realm);
      expect(text(next)).toEqual({ '/p/x/cli.js': 'A', '/p/lx/cli.js': 'W' });
      expect(next.links?.map(({ path }) => path)).toEqual(['/p/node_modules/.bin/x']);
    });

    it('what it made is removed or moved: the image knows none of it', async () => {
      const timed = { ...base, times: { '/p': [1, 2] } as ToolchainRecoveryTimes };
      const realm = realmOf(base);
      realm.mkdirSync('/p/made', {});
      realm.writeFileSync('/p/made/a', enc('a'));
      realm.writeFileSync('/p/made/b', enc('b'));
      const removed = await record(timed, { op: 'rm', path: '/p/made/a' }, realm);
      expect(Object.keys(removed.times ?? {})).toEqual(['/p']);
      const op = { op: 'rename', sourcePath: '/p/made/b', targetPath: '/p/x/cli.js' } as const;
      const moved = await record(timed, op, realm);
      expect(text(moved)).toEqual({});
      expect(Object.keys(moved.times ?? {}).sort()).toEqual(['/p', '/p/x']);
    });
  });
});
