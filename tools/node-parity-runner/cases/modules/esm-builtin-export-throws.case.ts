import type { ParityCase } from '../../src/types.ts';

/**
 * A guest's getter on a builtin throws as an ES module hands the name on: the guest catches its own
 * error, with its frames and its `stack`, frozen or not; only a cycle's early read has its stack cut
 * (F01). Node throws at the `import`, rifty at the read. A builtin a row: Node throws there once.
 */
const rows: [error: string, builtin: string, name: string, module: string][] = [
  ['plain', 'querystring', 'escape', "export { escape } from 'node:querystring';"],
  ['frozen', 'os', 'arch', "export { arch } from 'node:os';"],
  ['own stack', 'tty', 'isatty', "export { isatty } from 'node:tty';"],
  ['frozen', 'readline', 'clearLine', "export * from 'node:readline';"],
  ['frozen', 'zlib', 'crc32', "import { crc32 } from 'node:zlib'; export { crc32 };"],
];

export default {
  code: "import('./project/main.mjs');",
  setup: {
    files: {
      ...Object.fromEntries(
        rows.map(([, builtin, , module]) => [`project/${builtin}.mjs`, module]),
      ),
      'project/main.mjs': String.raw`import { createRequire } from 'node:module';
// Node's loader drops one more promise of the failed import.
process.on('unhandledRejection', () => {});
const made = {
  plain: () => new ReferenceError('plain'),
  frozen: () => Object.freeze(new ReferenceError('frozen')),
  'own stack': () => Object.assign(new ReferenceError('own'), { stack: 'its own' }),
};
for (const [kind, builtin, name] of ${JSON.stringify(rows.map((row) => row.slice(0, 3)))}) {
  const object = createRequire(import.meta.url)('node:' + builtin);
  const before = Object.getOwnPropertyDescriptor(object, name);
  const thrown = made[kind]();
  Object.defineProperty(object, name, { configurable: true, enumerable: true, get() { throw thrown; } });
  try {
    const ns = await import('./' + builtin + '.mjs');
    console.log(builtin, kind, 'read', typeof ns[name]);
  } catch (error) {
    const [head, first] = error.stack.split('\n');
    console.log(builtin, kind, error === thrown, error.name, head, '=>', String(first).trim().split(' (')[0]);
  }
  Object.defineProperty(object, name, before);
}
`,
    },
  },
} satisfies ParityCase;
