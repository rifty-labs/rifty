/**
 * Storage boundary (fault-classes `observable-order`): an option of bash's environment rifty lacks
 * is refused before the store sees any write, the login profiles' included. The store fails every
 * write, so a write before the refusal would be told instead of it.
 */
import { VfsError } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { createShellChildCommands } from '../src/child-commands.ts';
import { Shell } from '../src/index.ts';

const WRITES = /^(?:write|mkdir|rm|utimes|lutimes|copy|cp|rename|symlink|chmod|link|truncate)/u;

function failingStore() {
  const store = new MemoryFsSync();
  store.loadFixture({
    '/etc/profile': 'echo system > /work/system',
    '/home/u/.profile': 'echo user > /work/user',
    '/work/f': 'old\n',
  });
  const writes: string[] = [];
  const fs = new Proxy(store, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof value !== 'function') return value;
      if (typeof key !== 'string' || !WRITES.test(key)) return value.bind(target);
      return (...args: unknown[]) => {
        writes.push(`${key} ${String(args[0])}`);
        throw new VfsError('EIO', String(args[0]));
      };
    },
  });
  return { store, fs, writes };
}

async function bash(argv: string[], extra: Record<string, string>) {
  const { store, fs, writes } = failingStore();
  const commands = createShellChildCommands({ fileSystem: () => fs, uid: process.getuid?.() });
  const env = { PATH: '/usr/bin:/bin', HOME: '/home/u', ...extra };
  const at = { cwd: '/work', env, programs: [] };
  const found = commands.lookup('bash', argv, at);
  if (found.kind !== 'program') throw new Error(JSON.stringify(found));
  let stdout = '';
  let stderr = '';
  let exit: { code: number | null } | undefined;
  try {
    exit = await found.run({
      ...at,
      stdout: {
        write: (b) => {
          stdout += Buffer.from(b).toString();
        },
      },
      stderr: {
        write: (b) => {
          stderr += Buffer.from(b).toString();
        },
      },
      spawn: async () => {
        throw new Error('no child expected');
      },
    });
  } catch (error) {
    stderr += String(error);
  }
  const f = Buffer.from(store.readFileBytesSync('/work/f')).toString();
  return { status: exit?.code, stdout, stderr, writes, f };
}

it.each([
  [{ SHELLOPTS: 'pipefail:noclobber' }, 'shell.SHELLOPTS (noclobber)'],
  [{ SHELLOPTS: 'bogus:posix' }, 'shell.SHELLOPTS (posix)'],
  [{ BASHOPTS: 'cmdhist:nullglob' }, 'shell.BASHOPTS (nullglob)'],
  [{ SHELLOPTS: 'errexit', BASHOPTS: 'extglob' }, 'shell.BASHOPTS (extglob)'],
])('under %j a login bash is refused before its first write', async (extra, refusal) => {
  const result = await bash(['-lc', 'echo new > f'], extra);
  expect(result.writes).toEqual([]);
  expect(result).toMatchObject({ status: 1, stdout: '', f: 'old\n' });
  expect(result.stderr).toBe(`bash: Not implemented: ${refusal}\n`);
});

it('an option it has reaches the store, which fails loudly', async () => {
  const result = await bash(['-lc', 'echo new > f'], { SHELLOPTS: 'errexit:pipefail' });
  expect(result.writes[0]).toBe('writeFileSync /work/system');
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('EIO');
  expect(result.f).toBe('old\n');
});

it.each(['bash -c true 2>>f', `bash -c 'bash -c true 2>>f'`])(
  '%s, with nothing to tell, writes nothing',
  async (line) => {
    const { fs, writes } = failingStore();
    const env = { PATH: '/usr/bin:/bin', HOME: '/home/u' };
    const result = await new Shell({ cwd: '/work', env, fileSystem: fs }).run(line);
    expect({ code: result.exitCode, stderr: result.stderr, writes }).toEqual({
      code: 0,
      stderr: '',
      writes: [],
    });
  },
);
