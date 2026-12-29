// ADR-0623: a named import of any name Node v24.16.0 exports from a builtin rifty ships links, and
// reads what the default export's property reads (`undefined` for one rifty lacks). Node side: the
// generated list (`check:node-builtin-exports-drift` holds it to live Node; `process`: one fixed
// launch). Rifty side: every module the full composition registers (runtime-js's groups, net,
// sqlite); the isolate guest's own: `isolate-host/tests/node-builtin-names.test.ts`.
import { readFileSync } from 'node:fs';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import { sqliteBuiltins } from '@riftydev/net/internal/sqlite-builtins';
import { listBuiltins, loadBuiltin, registerBuiltins } from '../../../packages/io/src/index.ts';
// Its public entry registers every runtime-js group.
import '@riftydev/runtime-js';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { nodeBuiltinExports } from '../../../packages/io/src/generated/node-builtin-exports.ts';
import { EXTRA, LACKED } from '../../../packages/runtime-js/src/module-loader/builtin-names.ts';
import {
  ISOLATE_LACKS,
  nodeBuiltinNamesProgram,
  staleOn,
} from '../../fixtures/node-builtin-names.ts';

type Fs = typeof import('node:fs');
type ChildProcess = typeof import('node:child_process');

registerBuiltins([netBuiltins, sqliteBuiltins]);

async function program() {
  const files: Record<string, string> = { '/work/package.json': '{}' };
  for (const [name, text] of Object.entries(nodeBuiltinNamesProgram(listBuiltins()))) {
    files[`/work/${name}`] = text;
  }
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  return (await loader.import('./main.mjs', '/work/entry.mjs')) as {
    differ: string[];
    missing: Record<string, string[]>;
    threw: string[];
    lacked: Record<string, string[]>;
  };
}

it("every shipped builtin links Node's names; each reads what its property reads", async () => {
  const { differ, threw } = await program();
  expect(differ).toEqual([]);
  // A package takes a branch by a name it reads: a refusal waits for the call.
  expect(threw).toEqual([]);
});

it("a child in the same realm links Node's names over its own objects; the loader lists no other", async () => {
  const vfs = new MemoryFsSync();
  for (const [name, text] of Object.entries(nodeBuiltinNamesProgram(listBuiltins())))
    vfs.loadFixture({ [`/names/${name}`]: text });
  const loader = createModuleLoader(vfs, { cwd: '/' });
  // Its entry is read from the realm's own store.
  const { writeFileSync } = loader.require('node:fs', '/x.js') as Fs;
  writeFileSync(
    '/print.cjs',
    `const { differ, lacked } = require('module').createRequire('/names/')('./main.mjs');
process.stdout.write(JSON.stringify({ differ, lacked }));`,
  );
  const { execFile } = loader.require('node:child_process', '/x.js') as ChildProcess;
  // The program before it deleted one of an object they share: it links all the same.
  const shared = loader.require('node:querystring', '/x.js') as { escape: unknown };
  const { escape } = shared;
  Reflect.deleteProperty(shared, 'escape');
  const child = await new Promise<{ error: unknown; stdout: string; stderr: string }>((resolve) =>
    execFile('node', ['/print.cjs'], (error, stdout, stderr) => resolve({ error, stdout, stderr })),
  );
  shared.escape = escape;
  expect(child).toMatchObject({ error: null, stderr: '' });
  const { differ, lacked } = JSON.parse(child.stdout) as Awaited<ReturnType<typeof program>>;
  expect(differ).toEqual([]);

  // The loader's list has no name that every object came to have.
  const here = (await program()).lacked;
  const either: Record<string, string[]> = {};
  for (const module of Object.keys(here))
    either[module] = [...(here[module] ?? []), ...(lacked[module] ?? [])];
  for (const [module, names] of Object.entries(ISOLATE_LACKS))
    either[module]?.push(...names.split(' '));
  const list = [...LACKED].map(([id, names]) => [id.slice(5), names.join(' ')]);
  expect(staleOn(Object.fromEntries(list), either)).toEqual([]);
});

// The program above reds a name that links and is not Node's; this one, a name listed as rifty's own for nothing.
it("each name the loader keeps from linking is an object's, and none of Node's", () => {
  const stale = [...EXTRA].flatMap(([id, names]) => {
    const node = nodeBuiltinExports[id.slice(5)]?.split(' ') ?? [];
    const object = Object.keys(loadBuiltin(id.slice(5)) ?? {});
    return names.filter((name) => node.includes(name) || !object.includes(name));
  });
  expect(stale).toEqual([]);
});

const OWN = ['process', 'fs', 'child_process', 'os', 'util', 'stream', 'timers', 'console'];

// Its entry's own `require` is a load: names are taken there, not at an `import` after the deletion.
it('a child in the same realm links a name deleted after its entry required the module', async () => {
  // Each is the child's own object: the deletion reaches no other row.
  const deleted: Record<string, string> = {
    child_process: 'fork',
    console: 'table',
    fs: 'lchmodSync',
    'fs/promises': 'cp',
    os: 'arch',
    perf_hooks: 'constants',
    process: 'uptime',
    stream: 'pipeline',
    timers: 'setInterval',
    util: 'inherits',
    worker_threads: 'Worker',
  };
  const names = Object.entries(deleted);
  const vfs = new MemoryFsSync();
  names.forEach(([id, name], index) => {
    vfs.loadFixture({
      [`/late/${index}.mjs`]: `import * as ns from '${id}'; import { ${name} } from 'node:${id}';
export default [typeof ${name}, 'extra' in ns].join();`,
    });
  });
  const loader = createModuleLoader(vfs, { cwd: '/' });
  const { writeFileSync } = loader.require('node:fs', '/x.js') as Fs;
  writeFileSync(
    '/late.cjs',
    `const deleted = ${JSON.stringify(names)};
const load = require('module').createRequire('/late/');
const write = process.stdout.write.bind(process.stdout);
for (const [id, name] of deleted) {
  const module = require(id);
  delete module[name];
  module.extra = 1;
}
const said = {};
deleted.forEach(([id], index) => {
  try {
    said[id] = load('./' + index + '.mjs').default;
  } catch (error) {
    said[id] = error.message;
  }
});
write(JSON.stringify(said));`,
  );
  const { execFile } = loader.require('node:child_process', '/x.js') as ChildProcess;
  const child = await new Promise<{ error: unknown; stdout: string; stderr: string }>((resolve) =>
    execFile('node', ['/late.cjs'], (error, stdout, stderr) => resolve({ error, stdout, stderr })),
  );
  expect(child).toMatchObject({ error: null, stderr: '' });
  expect(JSON.parse(child.stdout)).toEqual(
    Object.fromEntries(names.map(([id]) => [id, 'undefined,false'])),
  );
});

it("a same-realm child's entry requires the child's own objects, the ones its imports give", async () => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/own/all.mjs': OWN.map((id) => `export { default as ${id} } from '${id}';`).join('\n'),
  });
  const loader = createModuleLoader(vfs, { cwd: '/' });
  const { writeFileSync } = loader.require('node:fs', '/x.js') as Fs;
  writeFileSync('/leaf.cjs', "setTimeout(() => process.stdout.write('leaf'), 30);");
  // The grandchild, begun by the child's own `spawn` after it is done, holds it until `close`.
  writeFileSync(
    '/own.cjs',
    `const all = require('module').createRequire('/own/')('./all.mjs');
const differ = ${JSON.stringify(OWN)}.filter((id) => require(id) !== all[id] || require('node:' + id) !== all[id]);
process.stdout.write(JSON.stringify([differ, require('process') === process]));
const leaf = require('child_process').spawn('node', ['/leaf.cjs']);
let out = '';
leaf.stdout.on('data', (data) => { out += data; });
leaf.on('close', (code) => process.stdout.write(out + code));`,
  );
  const cp = loader.require('node:child_process', '/x.js') as ChildProcess;
  const said = await new Promise((resolve) =>
    cp.execFile('node', ['/own.cjs'], (error, stdout, stderr) => resolve([error, stdout, stderr])),
  );
  expect(said).toEqual([null, '[[],true]leaf0', '']);
});

/** A browser host gives these (its own classes); no list of this process has them. */
const HOSTED: Record<string, readonly string[]> = {
  http: ['WebSocket', 'CloseEvent', 'MessageEvent'],
  url: ['URLPattern'],
};

// The compat table is the list: a name that comes leaves it, and none is added.
it('a name of Node that reads undefined stands in the compat table, and only such a name', async () => {
  const text = readFileSync(
    new URL('../../../docs/public/compat/modules.md', import.meta.url),
    'utf8',
  );
  const table = text
    .split("## Names of Node's built-ins that read `undefined`\n")[1]
    ?.split('\n## ')[0];
  const declared: Record<string, string[]> = {};
  for (const [, module, names] of table?.matchAll(/^\| `([^`]+)` \| `([^`]+)` \|$/gmu) ?? []) {
    declared[module as string] = (names as string).split(' ');
  }
  const missing: Record<string, string[]> = {};
  for (const [module, names] of Object.entries((await program()).missing)) {
    // `process.exitCode`, `fs.lchmod` on Linux: `undefined` is Node's own answer.
    const node = process.getBuiltinModule(`node:${module}`) as unknown as Record<string, unknown>;
    const left = names.filter(
      (name) => node[name] !== undefined && !HOSTED[module]?.includes(name),
    );
    if (left.length > 0) missing[module] = left;
  }
  expect(missing).toEqual(declared);
});
