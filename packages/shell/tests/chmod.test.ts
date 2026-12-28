import { readFileSync } from 'node:fs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { chmod } from '../src/commands/chmod.ts';
import { Shell } from '../src/index.ts';
import { makeCtx } from './_ctx.ts';

type Modes = Record<string, string>;
const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/chmod/linux.json', import.meta.url), 'utf8'),
) as {
  dirs: Modes;
  files: Modes;
  links: Record<string, string>;
  rows: [string[], number, string, string, Modes][];
};
const initial = { ...fixture.dirs, ...fixture.files };
function seed() {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/p', {});
  for (const path of Object.keys(fixture.dirs)) fs.mkdirSync(`/p/${path}`, {});
  for (const path of Object.keys(fixture.files)) fs.writeFileSync(`/p/${path}`, new Uint8Array());
  for (const [path, mode] of Object.entries(initial))
    fs.chmodSync(`/p/${path}`, Number.parseInt(mode, 8));
  for (const [path, target] of Object.entries(fixture.links)) fs.symlinkSync(target, `/p/${path}`);
  return fs;
}

for (const [args, exitCode, stdout, stderr, changed] of fixture.rows) {
  const line = ['chmod', ...args.map((arg) => `'${arg.replaceAll("'", "'\\''")}'`)].join(' ');
  it(line, async () => {
    const fs = seed();
    const shell = new Shell({ cwd: '/p', fileSystem: fs, env: { LC_ALL: 'C' } });
    expect(await shell.run(line)).toMatchObject({ exitCode, stdout, stderr });
    for (const [path, mode] of Object.entries({ ...initial, ...changed }))
      expect(fs.lstatSync(`/p/${path}`).mode?.toString(8), path).toBe(mode);
    for (const [path, target] of Object.entries(fixture.links))
      expect(fs.readlinkSync(`/p/${path}`)).toBe(target);
  });
}

it('help and which discover chmod', async () => {
  const shell = new Shell({ cwd: '/p', fileSystem: seed() });
  expect(await shell.run('which chmod && help chmod')).toMatchObject({
    exitCode: 0,
    stdout: 'chmod\nchmod — change file permissions\n',
  });
});

it('guards the whole recursive write before changing any file', async () => {
  const fs = seed();
  const batches: string[][] = [];
  const { ctx } = makeCtx({
    cwd: '/p',
    fileSystem: fs,
    mutationGuard: async (intents) => {
      batches.push(
        intents.map((intent) => (intent.kind === 'chmod' ? intent.path : intent.kind)).sort(),
      );
      throw new Error('denied');
    },
  });
  await expect(chmod(['-R', '700', 'd', 'tree'], ctx)).rejects.toThrow('denied');
  expect(batches).toEqual([['/p/d', '/p/tree', '/p/tree/b', '/p/tree/sub', '/p/tree/sub/a']]);
  for (const [path, mode] of Object.entries(initial))
    expect(fs.lstatSync(`/p/${path}`).mode?.toString(8)).toBe(mode);
});

it('never follows a replacement link while the guard is waiting', async () => {
  const fs = seed();
  const shell = new Shell({
    cwd: '/p',
    fileSystem: fs,
    mutationGuard: async (_, apply) => {
      fs.rmSync('/p/file', {});
      fs.symlinkSync('x', '/p/file');
      return await apply();
    },
  });
  expect(await shell.run('chmod 600 file')).toMatchObject({
    exitCode: 1,
    stderr: "chmod: changing permissions of 'file': target changed\n",
  });
  expect(fs.statSync('/p/x').mode).toBe(0o751);
  expect(fs.statSync('/p/f').mode).toBe(0o644);
});

it('reads permissions again after admission and for duplicate operands', async () => {
  const fs = seed();
  const shell = new Shell({
    cwd: '/p',
    fileSystem: fs,
    mutationGuard: async (_, apply) => {
      fs.chmodSync('/p/f', 0o720);
      return await apply();
    },
  });
  expect(await shell.run('chmod o=g,g=u file f')).toMatchObject({ exitCode: 0 });
  expect(fs.statSync('/p/f').mode).toBe(0o777);
});

it.each(['-L', '--preserve-root', '--no-preserve-root', '--help', '--version'])(
  'refuses %s before changing modes',
  async (option) => {
    const fs = seed();
    const { ctx } = makeCtx({ cwd: '/p', fileSystem: fs });
    await expect(chmod(['-R', option, '700', 'tree'], ctx)).rejects.toThrow(
      `shell.chmod.${option}`,
    );
    expect(fs.statSync('/p/tree').mode).toBe(0o755);
  },
);

it('a refused umask stops the line before chmod', async () => {
  const fs = seed();
  const shell = new Shell({ cwd: '/p', fileSystem: fs });
  await expect(shell.run('umask 077; chmod +x f')).rejects.toMatchObject({
    feature: 'shell.builtin',
  });
  expect(fs.statSync('/p/f').mode).toBe(0o644);
});
