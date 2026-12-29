import { RUN_NODE_TEST } from './run-node-test.ts';

/** What rifty's runner does not deliver (compat `node:test`): each names itself, none passes. */
export const REFUSED_FILES: Readonly<Record<string, string>> = {
  't.js': "require('node:test').test('ok', () => {});\n",
  'snapshot.js': `const { test, snapshot } = require('node:test');
test('ok', () => {});
test('snapshot', (t) => t.assert.snapshot({ a: 1 }));
test('file snapshot', (t) => t.assert.fileSnapshot({ a: 1 }, 'x.snapshot'));
test('serializers', () => snapshot.setDefaultSnapshotSerializers([]));
test('snapshot path', () => snapshot.setResolveSnapshotPath(() => ''));
`,
  'module.js': `const { mock, test } = require('node:test');
test('module', () => { mock.module('node:os', { exports: { EOL: 1 } }); });
`,
  'run.js': `const { run } = require('node:test');
for (const options of [{ watch: true }, { rerunFailuresFilePath: './r.json' }, { coverage: true }])
  try {
    run({ files: ['t.js'], isolation: 'none', ...options })
      .on('test:diagnostic', ({ message }) => /overage/.test(message) && console.log(message));
  } catch (e) { console.log(e.name + ': ' + e.message); }
`,
};

export const REFUSED = `${RUN_NODE_TEST}
const refused = (...args) => {
  try {
    const child = cp.spawn('node', args).on('close', () => console.log(args[0], 'ran'));
    // Node's watcher ends only with a signal.
    if (args[0] === '--watch') child.stdout.once('data', () => child.kill());
  }
  catch (e) { console.log(args[0], e.message); }
};
run(
  [['--test', '--test-isolation=none', '--experimental-test-coverage', 't.js']],
  [['snapshot.js']],
  [['run.js']],
  [['--experimental-test-module-mocks', '--no-warnings', 'module.js']],
  [['--test-update-snapshots', '--test-name-pattern=^snapshot$', 'snapshot.js']],
).then(() => {
  refused('--test-rerun-failures=r.json', '--test', 't.js');
  refused('--watch', '--test', 't.js');
});`;
