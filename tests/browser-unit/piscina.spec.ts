import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLock } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// piscina as it comes: its thread waits in `Atomics.wait` and reads its port with
// `receiveMessageOnPort` (ADR-0653). Expected output: live Node 24.16.0 on the same lock.
const POOL = `const { Piscina } = require('piscina');
const { join } = require('node:path');
(async () => {
  const pool = new Piscina({ filename: join(__dirname, 'task.cjs'), minThreads: 2, maxThreads: 2 });
  const threads = new Set();
  pool.on('message', (id) => threads.add(id));
  const sums = await Promise.all(Array.from({ length: 200 }, (_, n) => pool.run({ n, text: 'x'.repeat(n) })));
  console.log(\`\${sums.length} \${sums.every((sum, n) => sum === n * 2)}\`);
  console.log(await pool.run({ n: 1, text: '\\u044f' }, { name: 'named' }));
  await pool.run({ fail: true }).catch((e) => console.log(e.name, e.message));
  const stop = new AbortController();
  const late = pool.run({ forever: true }, { signal: stop.signal });
  setTimeout(() => stop.abort(), 200);
  await late.catch((e) => console.log(e.name));
  console.log(\`\${await pool.run({ n: 21, text: '' })} \${pool.threads.length}\`);
  await pool.close();
  console.log('closed');
})();
`;
const TASK = `module.exports = ({ n, text, fail, forever }) => {
  if (fail) throw new RangeError('no');
  if (forever) return new Promise(() => {});
  return n + (text.length || n);
};
module.exports.named = ({ text }) => 'named ' + text;
`;
const OUTPUT = `200 true
named я
RangeError no
AbortError
42 2
closed
`;

test('piscina runs its tasks by its own defaults, as in Node', async ({ page }) => {
  test.setTimeout(180_000);
  const scenario = 'bu-piscina';
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: scenario, persistence: 'ephemeral', hiddenEmptyBoot: true });
  try {
    const lock = registryLock(scenario);
    const files = {
      'package.json': readFileSync(
        new URL(`../registry-locks/${scenario}/package.json`, import.meta.url),
        'utf8',
      ),
      ...(lock === undefined ? {} : { 'package-lock.json': lock }),
      'main.cjs': POOL,
      'task.cjs': TASK,
    };
    for (const [path, contents] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${path}`, contents);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const run = await execLine(page, 'node main.cjs');
    expect(run.out.replaceAll('\r\n', '\n')).toBe(OUTPUT);
    expect(run.exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
