import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';
import type * as SealedFixture from './fixtures/sealed-playground-workbench.ts';

const PROGRAMS = {
  // A cache file written by one process and read by the next.
  'cache.cjs': `const fs = require('node:fs'), v8 = require('node:v8');
if (!fs.existsSync('cache.bin')) {
  const files = new Map([['a.js', { mtime: new Date(5), deps: new Set(['b', 'ж']), hash: Buffer.from('hash') }]]);
  const cache = { files, size: 10n ** 20n, floats: new Float64Array([0.5, -0]), error: new RangeError('old'), hole: [1, , 3], from: new URL('https://a.test/') };
  cache.self = cache;
  fs.writeFileSync('cache.bin', v8.serialize(cache));
  console.log('written');
} else {
  const c = v8.deserialize(fs.readFileSync('cache.bin')), a = c.files.get('a.js');
  console.log(c.self === c, a.mtime.getTime(), [...a.deps].join(), a.hash.toString(), c.size, c.floats.join(), c.error instanceof RangeError, 1 in c.hole, JSON.stringify(c.from));
  try { v8.serialize({ run() {} }); } catch (e) { console.log(e.name, e.message); }
}
`,
  'report.cjs': `const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('shop.db');
db.exec("CREATE TABLE IF NOT EXISTS sales (item TEXT, price REAL); DELETE FROM sales; INSERT INTO sales VALUES ('Tea', 2.5), ('tea', 1.5), ('Jam', 4)");
db.function('slug', { deterministic: true }, (text) => text.toLowerCase());
db.aggregate('median', { start: () => [], step: (list, x) => [...list, x], result: (list) => list.sort((a, b) => a - b)[list.length >> 1] });
const rows = db.prepare('SELECT slug(item) AS item, median(price) AS mid FROM sales GROUP BY 1 ORDER BY 1');
console.log(JSON.stringify(rows.all()), rows.columns().map((c) => c.name).join(), Object.getPrototypeOf(rows.get()), require('node:path').basename(db.location()));
db.exec("ATTACH 'old.db' AS Archive");
console.log(require('node:path').basename(db.location('Archive')), db.location('archive') === db.location('Archive'));
db.function('fail', () => { throw new TypeError('bad price'); });
try { db.prepare('SELECT fail()').get(); } catch (e) { console.log(e.name, e.message); }
`,
  'worker.cjs': `const { Worker } = require('node:worker_threads');
const source = \`const { parentPort, workerData } = require('worker_threads');
const add = require('./add.cjs');
console.log(__filename, process.argv.length);
import('./twice.mjs').then((m) => console.log('imported', m.default(4), m.os === require('os')));
parentPort.on('message', (n) => { parentPort.postMessage(add(n, workerData)); });\`;
const worker = new Worker(source, { eval: true, workerData: 40 });
worker.on('message', (sum) => { console.log('sum', sum); worker.terminate(); });
worker.on('exit', () => {
  new Worker("process.stdout.write('x'); throw new RangeError('from the thread')", { eval: true })
    .on('error', (e) => console.log(e.name, e.message)).on('exit', (code) => console.log('exit', code));
});
worker.postMessage(2);
`,
  'add.cjs': 'module.exports = (a, b) => a + b;\n',
  'twice.mjs': "import os from 'node:os';\nexport { os };\nexport default (n) => n * 2;\n",
  'broken.cjs': `new (require('node:worker_threads').Worker)('let = ;', { eval: true })
  .on('error', (e) => console.log(e.name, e.message)).on('exit', (code) => console.log('exit', code));
`,
  // A bundled browser build keeps what these read: a call's place, the thread, the wasm's own version.
  'process.cjs': `const { getCallSites } = require('node:util'), { basename } = require('node:path');
function named() { return getCallSites(1)[0]; }
const { functionName, scriptName, lineNumber, column } = named();
console.log(functionName, basename(scriptName), lineNumber, column);
console.log(process.versions.openssl, basename(require('node:module').findPackageJSON('./process.cjs', __filename)));
// A bundler that renames a function renames it for the program.
for (const [of, names] of [[process, 'abort ref unref constrainedMemory availableMemory resourceUsage threadCpuUsage'], [require('node:crypto'), 'X509Certificate'], [require('node:util'), 'getCallSites'], [require('node:module'), 'findPackageJSON']])
  console.log(names.split(' ').map((name) => of[name].name + '/' + of[name].length).join(' '));
new (require('node:worker_threads').Worker)("try { process.abort(); } catch (e) { console.log(e.name, e.code, e.message); }", { eval: true })
  .on('exit', (code) => {
    console.log('thread', code);
    require('node:child_process').spawn(process.execPath, ['-e', 'process.abort()'], { stdio: 'ignore' })
      .on('close', (...end) => {
        console.log('child', ...end);
        // The kernel knows the signal is caught (signal-exit listens to SIGIOT).
        require('node:child_process').spawn(process.execPath, ['-e', "for (const name of ['SIGABRT', 'SIGIOT', 'exit']) process.on(name, () => console.log(name)); process.abort()"], { stdio: ['ignore', 'inherit', 'ignore'] })
          .on('close', (...end) => console.log('caught', ...end));
      });
  });
`,
  // Declared gaps: Node runs both.
  'gaps.cjs': `const { Worker } = require('node:worker_threads');
new Worker("import 'node:fs'", { eval: true }).on('error', (e) => console.log(e.feature ?? e.message)).on('exit', (code) => console.log('exit', code));
`,
};
const LINES = [
  'node cache.cjs',
  'node cache.cjs',
  'node report.cjs',
  'node worker.cjs',
  'node broken.cjs',
  'node process.cjs',
];

function inNode(): string[] {
  const cwd = mkdtempSync(join(tmpdir(), 'builtin-members-'));
  try {
    for (const [name, text] of Object.entries({ ...PROGRAMS, 'package.json': '{}' }))
      writeFileSync(join(cwd, name), text);
    return LINES.map((line) =>
      execFileSync(process.execPath, line.split(' ').slice(1), { cwd, encoding: 'utf8' }),
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('v8.serialize, sqlite functions, eval Workers and rare process members run in the terminal as in Node', async ({
  page,
}) => {
  await gotoHarness(page);
  const outs = await page.evaluate(
    async ({ fixtureUrl, programs, lines }) => {
      const fixture = (await import(/* @vite-ignore */ fixtureUrl)) as typeof SealedFixture;
      await fixture.openSealedWorkbenchFixture({
        workspaceId: 'builtin-members-programs',
        persistence: 'ephemeral',
        plan: {
          kind: 'node-cli',
          id: 'scratch',
          starterId: 'builtin-members-programs',
          templateId: 'builtin-members-programs-v1',
          files: {
            '/package.json': '{"name":"programs","private":true}\n',
            ...Object.fromEntries(Object.entries(programs).map(([k, v]) => [`/${k}`, v])),
          },
          firstMaterialization: { kind: 'install' },
          entryPath: '/cache.cjs',
        },
      });
      try {
        const outs: string[] = [];
        for (const line of lines) outs.push((await fixture.executeProjectLine(line)).out);
        return outs;
      } finally {
        await fixture.closeSealedWorkbenchFixture();
      }
    },
    {
      fixtureUrl: sealedWorkbenchFixtureUrl,
      programs: PROGRAMS,
      lines: [...LINES, 'node gaps.cjs'],
    },
  );
  // The terminal is a TTY, the oracle's pipe is not.
  const plain = (out: string) => stripVTControlCharacters(out).replaceAll('\r', '').trim();
  const gaps = plain(outs.pop() ?? '').split('\n');
  expect(outs.map(plain)).toEqual(inNode().map(plain));
  expect(gaps.map((line) => line.replace(/^Not implemented: /u, '').split(' (')[0]).sort()).toEqual(
    ['exit 1', 'worker_threads.Worker.eval.module'],
  );
});
