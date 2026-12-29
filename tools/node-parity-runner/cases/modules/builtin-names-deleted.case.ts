import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

const MODULES =
  'process console module events stream stream/promises path path/posix path/win32 util util/types assert assert/strict dns dns/promises fs fs/promises readline readline/promises timers timers/promises async_hooks buffer child_process cluster crypto dgram diagnostics_channel domain http http2 https net os perf_hooks querystring string_decoder tls tty url v8 vm worker_threads zlib'.split(
    ' ',
  );
const file = (name: string) => `./${name.replace('/', '-')}.mjs`;

/** Once a program has loaded a module, deleting its names or adding one changes no import. */
const LOADED = `
const { deleteProperty, defineProperty } = Reflect;
// Node's own loader reads these off the object.
const path = /^(resolve|isAbsolute|toNamespacedPath|normalize|(dir|base)name|posix)$/;
const KEEP = { process: /^env$/, module: /^_/, path, 'path/posix': path, fs: /Sync$/ };
const wrong = {};
const check = (name, file) => {
  const object = require(name);
  const own = Object.getOwnPropertyDescriptors(object);
  const names = Object.keys(object).filter((key) => own[key].configurable && !KEEP[name]?.test(key));
  for (const key of names) deleteProperty(object, key);
  if (Object.isExtensible(object)) object.addedLater = 1;
  let ns;
  try {
    ({ ns } = require(file));
  } finally {
    deleteProperty(object, 'addedLater');
    for (const key of names) defineProperty(object, key, own[key]);
  }
  if (names.length === 0) throw Error(name + ': nothing to delete');
  wrong[name] = [...names.filter((key) => !(key in ns)), ...['addedLater'].filter((key) => key in ns)];
};
${MODULES.map((name) => `check('${name}', '${file(name)}');`).join('\n')}
console.log(JSON.stringify(wrong));
`;

/** Which way of getting a module takes its names; `syncBuiltinESMExports()` adds and drops none. */
const WAYS = `
const { createRequire, syncBuiltinESMExports } = require('module');
const objects = {
  'process': [process, 'cpuUsage', () => require('process')],
  'util/types': [require('util').types, 'isDate', () => createRequire('/x.js')('util/types')],
  'fs/promises': [require('fs').promises, 'access', () => process.getBuiltinModule('fs/promises')],
  'timers/promises': [require('timers').promises, 'setTimeout', () => process.getBuiltinModule('node:timers/promises')],
  'dns/promises': [require('dns').promises, 'lookup', () => {}],
};
(async () => {
  for (const [id, [object, name, load]] of Object.entries(objects)) {
    object.before = 1;
    load();
    const own = Object.getOwnPropertyDescriptor(object, name);
    delete object[name];
    object.after = 1;
    syncBuiltinESMExports();
    const ns = await import('node:' + id);
    const seen = () => [name in ns, typeof ns[name], 'before' in ns, 'after' in ns, 'late' in ns];
    const first = seen();
    object.late = 1;
    delete object.before;
    syncBuiltinESMExports();
    console.log(id, first, seen(), ns.before);
    Object.defineProperty(object, name, own);
  }
})();
`;

/** A graph that did not load has settled the names of the builtins it reached. */
const FAILED = {
  os: ['arch', 'await 1;'],
  querystring: ['escape', "import './absent.mjs';"],
  util: ['inherits', "import './invalid.mjs';"],
  dns: ['lookup', "import { absent } from './named.mjs';"],
};
const failed = `
const load = [require, (file) => import(file)];
(async () => {
  for (const [index, id] of ${JSON.stringify(Object.keys(FAILED))}.entries()) {
    const object = process.getBuiltinModule(id);
    const name = ${JSON.stringify(Object.values(FAILED).map(([name]) => name))}[index];
    const end = await (async () => load[index % 2]('./failed-' + id + '.mjs'))().then(() => 'loaded', () => 'failed');
    const value = object[name];
    delete object[name];
    object.added = 1;
    const { ns } = await import('./' + id + '.mjs');
    console.log(id, end, name in ns, 'added' in ns);
    object[name] = value;
  }
})();
`;

/** ADR-0623: Node takes a builtin's names when a program, or a file loaded before it, first loads it. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 8,
  cwd: '/project',
  setup: {
    files: {
      ...Object.fromEntries(
        MODULES.map((name) => [
          `project/${file(name).slice(2)}`,
          `import * as ns from 'node:${name}';\nexport { ns };`,
        ]),
      ),
      'project/loaded.cjs': LOADED,
      ...Object.fromEntries(
        Object.entries(FAILED).map(([id, [, rest]]) => [
          `project/failed-${id}.mjs`,
          `import 'node:${id}';\n${rest}`,
        ]),
      ),
      'project/invalid.mjs': 'const = 1;',
      'project/failed.cjs': failed,
      'project/ways.cjs': WAYS,
      'project/own.mjs': `import * as os from 'node:os';
import * as p from 'node:process';
console.log('own', typeof os.arch, 'added' in os, 'added' in p);`,
      // \`os\` alone is loaded here: the others' objects come without a load.
      'project/first.cjs': `
const { promises } = require('fs');
for (const [object, name] of [[process, 'cpuUsage'], [module.constructor, 'isBuiltin'], [promises, 'access'], [require('os'), 'arch']]) {
  delete object[name];
  object.added = 1;
}`,
      'project/main.mjs': `import * as p from 'node:process';
import * as m from 'node:module';
import * as f from 'node:fs/promises';
import * as o from 'node:os';
console.log('cpuUsage' in p, 'isBuiltin' in m, 'access' in f, 'arch' in o, [p, m, f, o].map((ns) => 'added' in ns));`,
      'project/named.mjs': `import { cpuUsage } from 'node:process';`,
    },
  },
  code: `${RUN_NODE}
(async () => {
  await run(['loaded.cjs']);
  await run(['ways.cjs']);
  await run(['failed.cjs']);
  // A child begins with its own; a thread: \`builtin-names-thread\`.
  const os = require('os');
  const { arch } = os;
  delete os.arch;
  os.added = 1;
  await run(['own.mjs']);
  os.arch = arch;
  delete os.added;
  await run(['-r', './first.cjs', 'main.mjs']);
  await run(['--import', './first.cjs', 'main.mjs']);
  await run(['main.mjs'], { env: { NODE_OPTIONS: '-r ./first.cjs' } });
  await run(['-r', './first.cjs', 'named.mjs'], { show: (text) => text.match(/^SyntaxError.*?'cpuUsage'/gm) });
})();
`,
} satisfies ParityCase;
