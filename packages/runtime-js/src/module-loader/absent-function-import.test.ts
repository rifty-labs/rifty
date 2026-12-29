// ADR-0621 §2: a function of an absent module is one stand-in by every way in — two reads,
// `require`, default, named and namespace import — over every absence group; `util.promisify`
// takes it as Node's (Vite's `promisify(gzip)` and `promisify(execFile)` at load), the call throws.
import { getBuiltinModule } from 'node:process';
import {
  type BuiltinGroup,
  NotImplementedError,
  childProcessAbsent,
  netAbsent,
  readlineAbsent,
  registerBuiltins,
  sqliteAbsent,
  vmAbsent,
  wasiAbsent,
  workerThreadsAbsent,
  zlibAbsent,
} from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { baseBuiltins } from '../builtins/groups/base.ts';
import { createModuleLoader } from './loader.ts';

const ABSENT: BuiltinGroup[] = [
  childProcessAbsent,
  workerThreadsAbsent,
  readlineAbsent,
  vmAbsent,
  wasiAbsent,
  netAbsent,
  sqliteAbsent,
  zlibAbsent,
];
registerBuiltins([baseBuiltins, ...ABSENT]);

const MODULES = ABSENT.flatMap((group) => Object.keys(group.builtins));
const FROM = '/work/main.js';

/** Node's function names of `module`, as its stand-in's are generated. */
const functionNames = (module: string) => {
  const node = getBuiltinModule(`node:${module}`) as Record<string, unknown>;
  return Object.keys(node).filter((name) => typeof node[name] === 'function');
};

/** `sqlite` is a package's name in Node: the builtin is `node:sqlite` alone. */
const bareName = (module: string) => (module === 'sqlite' ? 'node:sqlite' : module);

it.each(MODULES)('node:%s: one stand-in per function by every way in', async (module) => {
  const names = functionNames(module);
  const bare = bareName(module);
  expect(names.length).toBeGreaterThan(0);
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/work/package.json': '{}',
    '/work/main.mjs': `
import * as ns from 'node:${module}';
import def, { ${names.map((name, i) => `${name} as n${i}`).join(', ')} } from '${bare}';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export const named = [${names.map((_, i) => `n${i}`).join(', ')}];
export const viaNs = ${JSON.stringify(names)}.map((name) => ns[name]);
export const viaDefault = ${JSON.stringify(names)}.map((name) => def[name]);
export const viaRequire = ${JSON.stringify(names)}.map((name) => require('node:${module}')[name]);
export const same = def === ns.default && def === require('${bare}');`,
  });
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  const main = (await loader.import('./main.mjs', FROM)) as Record<string, unknown>;
  expect(main.same).toBe(true);
  const required = loader.require(bare, FROM) as Record<string, unknown>;
  const twice = names.map((name) => required[name]);
  expect(names.map((name) => typeof required[name])).toEqual(names.map(() => 'function'));
  for (const way of ['named', 'viaNs', 'viaDefault', 'viaRequire'])
    expect(main[way], way).toEqual(twice);
  for (const [i, name] of names.entries())
    expect((main.named as unknown[])[i], name).toBe(required[name]);
});

it('util.promisify takes a stand-in as Node’s function; the promisified call throws by name', async () => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/work/package.json': '{}' });
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  const { callbackify, promisify } = loader.require('util', FROM) as typeof import('node:util');
  const zlib = loader.require('zlib', FROM) as Record<string, (...args: unknown[]) => unknown>;
  const childProcess = loader.require('child_process', FROM) as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const gzip = promisify(zlib.gzip as never) as (...args: unknown[]) => Promise<unknown>;
  expect([gzip.name, gzip.length]).toEqual(['asyncBufferWrapper', 3]);
  await expect(gzip('x')).rejects.toBeInstanceOf(NotImplementedError);
  await expect(gzip('x')).rejects.toMatchObject({ feature: 'zlib.gzip' });
  const gzipCb = callbackify(zlib.gzip as never) as unknown as (...args: unknown[]) => void;
  expect([gzipCb.name, gzipCb.length]).toEqual(['asyncBufferWrapperCallbackified', 4]);
  expect(() => gzipCb('x', () => {})).toThrow(NotImplementedError);
  // Node's custom forms for `exec`, `execFile`: promisify returns each; its call gives a promise,
  // rejected by its own name (goal I5: Node's gives a promise).
  for (const name of ['exec', 'execFile']) {
    const promisified = promisify(childProcess[name] as never) as () => unknown;
    expect(promisified).toBe(
      (childProcess[name] as unknown as Record<symbol, unknown>)[promisify.custom],
    );
    expect(promisified.name).toBe(name);
    let made: unknown;
    expect(() => {
      made = promisified();
    }).not.toThrow();
    await expect(made).rejects.toThrow(
      `Not implemented: child_process.${name}[Symbol(nodejs.util.promisify.custom)]`,
    );
  }
});

it.each(MODULES)('node:%s: each stand-in is wrapped at load, as Node’s function', (module) => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/work/package.json': '{}' });
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  type Wrap = (fn: unknown, message: string) => unknown;
  const util = loader.require('util', FROM) as Record<string, Wrap>;
  const absent = loader.require(bareName(module), FROM) as Record<string, unknown>;
  for (const name of functionNames(module))
    for (const wrap of ['promisify', 'callbackify', 'deprecate'])
      expect(typeof util[wrap]?.(absent[name], 'old'), `${wrap} ${name}`).toBe('function');
});

it('a spread copies function members and throws at the first data member, as a read does', () => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/work/package.json': '{}' });
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  const childProcess = loader.require('child_process', FROM) as Record<string, unknown>;
  expect(Object.keys({ ...childProcess })).toEqual(Object.keys(childProcess));
  expect(() => ({ ...(loader.require('zlib', FROM) as object) })).toThrow(
    'Not implemented: zlib.constants',
  );
});
