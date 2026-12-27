/**
 * `assert(x)` quotes the compilation its function is of, as Node does, whatever became of the file
 * (parity `assert/places` has the reloads). What the realm keeps of a compilation ends with its closures.
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import '../index.ts';
import { realmRecord } from '@riftydev/io';
import { STACK_HOOK_OWNER } from '@riftydev/io/errors';
import { nameEvalScript, scriptText } from '../../internal/error-stack-hook.ts';
import { createModuleLoader } from '../../module-loader/loader.ts';
import { nodeAssert } from './index.ts';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

type Check = (list: unknown[]) => void;
interface Records {
  readonly texts: ReadonlyMap<string, unknown>;
  readonly modules: ReadonlyMap<string, string>;
  readonly shifted: ReadonlyMap<string, unknown>;
}

const records = Reflect.get(realmRecord, STACK_HOOK_OWNER) as Records;

async function collected(done: () => boolean): Promise<void> {
  for (let i = 0; i < 20 && !done(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    gc();
  }
}

/** The loader's own file system: no realm mirror here. */
function files(text: string) {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/work/a.js': text });
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  return { vfs, load: (id = './a.js') => loader.require(id, '/work/main.js') };
}

function thrown(check: Check): Error {
  try {
    check([]);
  } catch (error) {
    return error as Error;
  }
  throw new Error('passed');
}

const quoted = (call: string) => `The expression evaluated to a falsy value:\n\n  ${call}\n`;
const TEXT =
  "const assert = require('assert');\nmodule.exports = (list) => assert(list.length > 1);\n";

it.each([
  ['', '/* a shorter file */'],
  ['#!/usr/bin/env node\n', TEXT.replace('> 1', '> 2')],
  ["const late = () => import('./b.js'); ", ''],
])('quotes the text it loaded, %j before it, once the file is another', (head, after) => {
  const { vfs, load } = files(head + TEXT);
  const check = load() as Check;
  vfs.loadFixture({ '/work/a.js': after });
  expect(thrown(check).message).toBe(quoted('assert(list.length > 1)'));
});

const RELOADS = `const assert = require('assert');
const file = require.resolve('./b.js');
module.exports = (rewrite) => {
  const first = require(file);
  for (let n = 1; n <= 300; n++) { rewrite(n); delete require.cache[file]; module.children.length = 0; require(file); }
  return first;
};`;
const reloaded = (n: number) =>
  `const late = () => import('./a.js'); module.exports = (list) => require('assert')(list.length > ${n});`;
const kept = () =>
  Object.values({ t: records.texts, m: records.modules, s: records.shifted }).map(
    (map) => [...map.keys()].filter((url) => url.includes('b.js')).length,
  );

it('keeps nothing of the 300 loads whose functions are gone, all of the one that lives', async () => {
  const { vfs, load } = files(RELOADS);
  vfs.loadFixture({ '/work/b.js': reloaded(0) });
  const first = (load() as (rewrite: (n: number) => void) => Check)((n) =>
    vfs.loadFixture({ '/work/b.js': reloaded(n) }),
  );
  expect(kept()).toEqual([301, 301, 301]);
  await collected(() => kept()[0] === 2);
  // The first, and the last, which `require.cache` holds.
  expect(kept()).toEqual([2, 2, 2]);
  const error = thrown(first);
  expect(error.message).toBe(quoted('(list.length > 0)'));
  expect(error.stack).toMatch(/\/work\/b\.js:1:82\)?\n/);
});

it('names the file, not its own name for the script, where a second load gave a text to `eval`', () => {
  const { vfs, load } = files(`const file = require.resolve('./b.js');
const load = () => { delete require.cache[file]; return require(file); };
module.exports = [load(), load()].map((make) => make().stack.replaceAll(/\\n    at (?!eval).*/g, ''));`);
  vfs.loadFixture({ '/work/b.js': "module.exports = () => eval('new Error(1)');" });
  const stack = 'Error: 1\n    at eval (eval at module.exports (/work/b.js), <anonymous>:1:1)';
  expect(load()).toEqual([stack, stack]);
});

it('keeps the place of an error whose module left no function, until the error goes', async () => {
  const late = "const late = () => import('./x.js'); ";
  const { vfs, load } = files(`${late}throw new Error('first');`);
  const caught = () => {
    try {
      return load();
    } catch (error) {
      return error as Error;
    }
  };
  const mine = () => [...records.modules.values()].filter((file) => file === '/work/a.js').length;
  await collected(() => mine() === 0);
  let errors: unknown[] | undefined = [caught()];
  vfs.loadFixture({ '/work/a.js': `/* longer */ ${late}throw new Error('second');` });
  errors.push(caught());
  await collected(() => false);
  expect(mine()).toBe(2);
  expect(
    errors.map((error) => /\/work\/a\.js:\d+:\d+/.exec((error as Error).stack ?? '')?.[0]),
  ).toEqual(['/work/a.js:1:44', '/work/a.js:1:57']);
  errors = undefined;
  await collected(() => mine() === 0);
  expect(mine()).toBe(0);
});

it('a second `node -e` finds the stack slot as the first did, and all share the 16 M characters', () => {
  const slot = () => Reflect.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
  const before = slot();
  const texts = Array.from({ length: 40 }, (_, n) => `void ${n};//${'x'.repeat(1 << 20)}`);
  const urls = texts.map((text) => nameEvalScript('[eval]', text, []));
  expect(slot()).toEqual(before);
  expect(new Set(urls).size).toBe(40);
  const held = urls.filter((url) => scriptText(url) !== undefined);
  expect(held).toEqual(urls.slice(-15));
  expect(scriptText(urls[39] as string)).toBe(texts[39]);
});

it('keeps 16 M characters of what `vm.runInThisContext` ran, and the name of the rest', () => {
  const { load } = files(`const vm = require('vm');
globalThis.assert = require('assert');
const run = (n) => vm.runInThisContext('(() => assert(' + n + ' < 0)) //' + 'x'.repeat(1 << 20), { filename: '/work/ran.js' });
module.exports = Array.from({ length: 40 }, (_, n) => run(n));`);
  const checks = load() as Check[];
  const sizes = [...records.texts.values()].map((text) => (text as string).length ?? 0);
  expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThan(17 << 20);
  expect(thrown(checks[39] as Check).message).toBe(quoted('assert(39 < 0)'));
  for (const old of [checks[0], checks[1]] as Check[]) {
    const error = thrown(old);
    expect(error.message).toBe('false == true');
    expect(error.stack).toContain('/work/ran.js:1:8');
  }
});

it('keeps the text of a `vm.compileFunction` as long as its function', async () => {
  const { load } = files(`const vm = require('vm');
module.exports = () => Array.from({ length: 300 }, (_, n) =>
  vm.compileFunction('assert(list.length > ' + n + ')', ['assert', 'list'], { filename: '/work/made.js' }));`);
  let made: unknown[] | undefined = (load() as () => unknown[])();
  const mine = () => [...records.texts.keys()].filter((url) => url.includes('made.js')).length;
  expect(mine()).toBe(300);
  const last = made[299] as (assert: unknown, list: unknown[]) => void;
  made = undefined;
  await collected(() => mine() <= 1);
  expect(mine()).toBe(1);
  const assert = nodeAssert();
  expect(thrown((list) => last(assert, list)).message).toBe(quoted('assert(list.length > 299)'));
});
