/**
 * A template module's record (ADR-0572 Corrections 2026-12-21) carries the async context rewrite
 * (ADR-0636) and its column shifts: a package of the template prints what it prints under live
 * `node` — stores over `await`, `for await`, async generators and `eval`, the columns of a stack —
 * in a run whose own file has nothing to rewrite.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import type { CjsAnalysis } from '../../runtime-js/src/module-loader/cjs-source-rewrite.ts';
import { createSandbox, registerTemplate } from '../src/index.ts';
import { registeredTemplate } from '../src/template.ts';
import { smallArtifact } from './small-template.ts';
import { nodeRun, workers } from './support.ts';

workers();

type Index = ReturnType<typeof registeredTemplate>['index'] & {
  analysis(bytes: Uint8Array): { cjs?: CjsAnalysis } | undefined;
};

const FILES: Readonly<Record<string, string>> = {
  'store/index.js': `const { AsyncLocalStorage } = require('node:async_hooks');
const S = new AsyncLocalStorage();
const tick = () => new Promise((resolve) => setTimeout(resolve, 1));
async function* two() { await tick(); yield S.getStore(); await null; yield S.getStore(); }
const read = async (id) => {
  const seen = [S.getStore()];
  await tick(); seen.push(S.getStore());
  for await (const s of two()) seen.push(s);
  try { await Promise.reject(new Error('x')); } catch { seen.push(S.getStore()); }
  seen.push(await eval('(async () => { await tick(); return S.getStore(); })()'));
  seen.push(typeof (await import('node:path')).join);
  return id + ':' + seen.join();
};
module.exports = () => Promise.all([1, 2, 3].map((id) => S.run('s' + id, read, id)));
`,
  // The mark is a longer run than any in the text, a global of its own.
  'mark/index.cjs': `const { AsyncLocalStorage } = require('node:async_hooks');
const S = new AsyncLocalStorage(); const ª = 'own';
module.exports = () => S.run('kept', async () => { await null; await 1; return ª + S.getStore(); });
`,
  // The letter, and nothing that reads the cell: the name stays the program's (`main.js` takes it).
  'free/index.js': `/* ªª */ module.exports = () => Function('return 1')();
`,
  // The same of an ES module: an export's name, which the loader writes out decoded.
  'name/index.mjs': `/* ªª */ const x = () => 'named'; export { x as "\\u00aa\\u00aa\\u00aa" };
`,
  // The columns behind the rewrite's insertions; the last one stands for a wrap's `value`.
  'stack/index.js': `const at = (e) => e.stack.split('\\n').slice(1).filter((l) => l.includes('stack')).map((l) => /:\\d+:\\d+/.exec(l)[0]).join();
const first = async () => { await 0; return at(new Error('1')); };
module.exports = async () => {
  const a = await first(); const b = [await 1, at(new Error('2'))]; const c = await (async () => { await 0; try { null.x; } catch (e) { return at(e); } })();
  const d = await (async () => { try { for (const x of await 0) x; } catch (e) { return at(e); } })();
  return [a, b, c, d].join(' ');
};
`,
};
const MAIN = `'use strict';
Promise.all(['store', 'mark/index.cjs', 'free', 'stack'].map((name) => require(name)()).concat(require('name/index.mjs').ªªª())).then((all) => {
  for (const one of all) console.log(String(one));
  console.log((globalThis.ªªª = 42));
});
`;

it('a template package keeps its stores over await and reports the source’s columns, as live node', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'template-async-context-'));
  try {
    for (const [path, text] of Object.entries(FILES)) {
      mkdirSync(dirname(join(dir, 'node_modules', path)), { recursive: true });
      writeFileSync(join(dir, 'node_modules', path), text);
    }
    writeFileSync(join(dir, 'main.js'), MAIN);
    const node = await nodeRun(['main.js'], { cwd: dir, env: {} });
    expect(node).toMatchObject({ status: 0, stderr: '' });
    expect(node.stdout).toContain('1:s1,s1,s1,s1,s1,s1,function');

    const template = await registerTemplate(smallArtifact(FILES, 'async-context'));
    const index = registeredTemplate(template).index as Index;
    // Each file runs from a record: without one the loader's own analysis would answer.
    for (const path of Object.keys(FILES).filter((name) => !name.endsWith('.mjs'))) {
      const { bytes } = index.get(`/node_modules/${path}`) as unknown as { bytes: Uint8Array };
      expect(index.analysis(bytes)?.cjs, path).toBeDefined();
    }
    const sandbox = await createSandbox({ template });
    try {
      await sandbox.writeFile('/workspace/main.js', MAIN);
      const run = await sandbox.exec('main.js');
      expect(run.stdout).toBe(node.stdout);
      expect(run).toMatchObject({ exitCode: 0, stderr: '' });
    } finally {
      await sandbox.destroy();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('leaves the global object of the process that registers a template as it was', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'template-consumer-'));
  try {
    writeFileSync(join(dir, 'small.gz'), smallArtifact(FILES, 'consumer'));
    const host = new URL('../dist/index.js', import.meta.url).href;
    writeFileSync(
      join(dir, 'main.mjs'),
      `import { readFileSync } from 'node:fs';
      import { createSandbox, registerTemplate } from ${JSON.stringify(host)};
      fetch; crypto; navigator; // Node defines its lazy ones when they are read
      if (process.argv[2] === 'frozen') Object.freeze(globalThis);
      if (process.argv[2] === 'taken') globalThis.ª = { e: 7 };
      if (process.argv[2] === 'inherited') Object.prototype.ª = { e: 7 };
      const keys = () => Reflect.ownKeys(globalThis).map(String);
      const own = keys();
      const template = await registerTemplate(readFileSync('small.gz'));
      const sandbox = await createSandbox({ template });
      await sandbox.writeFile('/workspace/main.js', "require('mark/index.cjs')().then(console.log)");
      console.log((await sandbox.exec('main.js')).stdout.trim());
      await sandbox.destroy();
      const now = keys();
      console.log('added', now.filter((k) => !own.includes(k)), 'gone', own.filter((k) => !now.includes(k)));
      process.exit(0);`,
    );
    for (const how of ['plain', 'frozen', 'taken', 'inherited'])
      expect(await nodeRun(['main.mjs', how], { cwd: dir, env: {} }), how).toMatchObject({
        stdout: 'ownkept\nadded [] gone []\n',
        stderr: '',
        status: 0,
      });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
