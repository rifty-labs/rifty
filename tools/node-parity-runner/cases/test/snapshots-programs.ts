import { RUN_NODE_TEST } from './run-node-test.ts';

/** `t.assert.snapshot`, `t.assert.fileSnapshot`, `snapshot.*`, `--test-update-snapshots`: written, read, compared. */
export const SNAPSHOT_FILES: Readonly<Record<string, string>> = {
  'names.test.js': `
const { describe, it, test } = require('node:test');
test('an object', (t) => {
  t.assert.snapshot({ a: 1, list: [1, 'two'], none: undefined, when: new Date(0) });
  t.assert.snapshot('twice');
});
describe('suite', () => {
  it('back\`tick \${name} \\\\ "quote"\\n line', async (t) => {
    t.assert.snapshot('back\`tick \${value} \\\\ "quote"\\n line\\u2028 é 😀');
    await t.test('sub', (s) => s.assert.snapshot(null));
  });
});
test('own serializers', (t) => t.assert.snapshot({ a: 1 }, { serializers: [(v) => v.a, (v) => 'a=' + v] }));
`,
  'files.test.mjs': `
import { test } from 'node:test';
test('to a file', (t) => {
  t.assert.fileSnapshot({ a: '\`' }, 'made/deep/object.json');
  t.assert.fileSnapshot('<p>text</p>', './made/page.html', { serializers: [(v) => v + '\\n'] });
});
`,
  'settings.js': `
const { snapshot, test } = require('node:test');
const { basename, join } = require('node:path');
snapshot.setResolveSnapshotPath((path) => join(process.cwd(), 'kept', basename(path) + '.snap'));
snapshot.setDefaultSnapshotSerializers([(v) => JSON.stringify(v), (v) => v.toUpperCase()]);
test('set', (t) => t.assert.snapshot({ key: 'value' }));
`,
  'changed.js': `
const { test } = require('node:test');
test('was another', (t) => t.assert.snapshot({ a: 2 }));
test('same', (t) => t.assert.snapshot('same'));
test('new', (t) => t.assert.snapshot('new'));
test('file was another', (t) => t.assert.fileSnapshot('b', 'changed.txt', { serializers: [String] }));
`,
  'changed.js.snapshot':
    'exports[`was another 1`] = `\n{\n  "a": 1\n}\n`;\n\nexports[`same 1`] = `\n"same"\n`;\n',
  'changed.txt': 'a',
  'malformed.js': `
const { test } = require('node:test');
test('malformed', (t) => t.assert.snapshot(1));
`,
  'malformed.js.snapshot': 'exports = null;',
  'throws.js': `
const { test } = require('node:test');
test('throws', (t) => {
  try { t.assert.snapshot(1); } catch (e) { console.log(e.code, e.message, e.cause.name, e.cause.message); }
});
`,
  'throws.js.snapshot': 'exports[`throws 1`] = missing;',
  // What a serializer gives is no text: the file stays as it was, updated or not.
  'no-text.js': `
const { test } = require('node:test');
const given = { promise: async (v) => v, object: (v) => ({ v }), array: () => [65], none: () => undefined };
for (const [name, serializer] of Object.entries(given))
  test(name, (t) => t.assert.fileSnapshot('x', 'made-before.txt', { serializers: [serializer] }));
process.on('exit', () => console.log('left', JSON.stringify(require('node:fs').readFileSync('made-before.txt', 'utf8'))));
`,
  'made-before.txt': 'mine',
  'getter.js': `
Object.defineProperty(require('node:vm'), 'Script', { enumerable: true, get() { throw new Error('read'); } });
const { test } = require('node:test');
test('nothing of vm', (t) => t.assert.ok(true));
`,
  'refused.js': `
const { snapshot, test } = require('node:test');
const tell = (name, fn) => {
  try { fn(); console.log(name, 'ran'); }
  catch (e) { console.log(name, e.name, e.code, e.message, e.cause?.message, e.filename); }
};
for (const value of [undefined, 1, [1]]) {
  tell('path ' + value, () => snapshot.setResolveSnapshotPath(value));
  tell('serializers ' + value, () => snapshot.setDefaultSnapshotSerializers(value));
}
test('arguments', (t) => {
  snapshot.setResolveSnapshotPath(() => null);
  tell('no name', () => t.assert.snapshot(1));
  snapshot.setResolveSnapshotPath((path) => path + '.snapshot');
  tell('options', () => t.assert.snapshot(1, 1));
  tell('serializers', () => t.assert.snapshot(1, { serializers: [1] }));
  tell('no text', () => t.assert.snapshot(1, { serializers: [() => { throw new Error('mine'); }] }));
  tell('path', () => t.assert.fileSnapshot(1));
  tell('directory', () => t.assert.fileSnapshot(1, '.'));
  tell('missing', () => t.assert.fileSnapshot(1, 'nowhere.txt'));
});
`,
};

const HEAD = `${RUN_NODE_TEST}
const fs = require('node:fs');
const update = '--test-update-snapshots';
const written = () => {
  for (const path of fs.readdirSync('.', { recursive: true }).sort())
    if (/snap|made/.test(path) && fs.statSync(path).isFile())
      console.log('== ' + path + '\\n' + fs.readFileSync(path, 'utf8'));
};
`;

/** Every command `node --test` in one process: a plain child has its own copy of the files in the parity runner. */
export const SNAPSHOTS_IN_ONE_PROCESS = `${HEAD}
const none = '--test-isolation=none';
const given = [
  [['--test', none, 'names.test.js', 'files.test.mjs']],
  [['--test', none, 'settings.js']],
  [['--test', none, 'changed.js']],
];
(async () => {
  await run(...given, [['malformed.js']], [['throws.js']], [['refused.js']], [['refused.js'], { NODE_OPTIONS: update }]);
  written();
  await run(...given.map(([args]) => [[update, ...args]]), [[update, 'no-text.js']], [['getter.js']]);
  written();
  await run(...given);
})();`;

/** A process per file, and `node file.js`: run where a child has the project's files (`tests/browser-unit`). */
export const SNAPSHOTS_IN_PROCESSES = `${HEAD}
const given = [
  [['--test', '--test-concurrency=1', 'names.test.js', 'files.test.mjs']],
  [['settings.js']],
  [['changed.js']],
];
(async () => {
  await run(...given.map(([args]) => [[update, ...args]]));
  written();
  await run(...given);
})();`;
