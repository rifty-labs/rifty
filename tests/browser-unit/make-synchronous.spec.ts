import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLock } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// make-synchronous 3 by its README: the wrapped function loads a dependency with `import()`. The
// package compiles the function's text with `code => eval(code)` in its `{ eval: true }` Worker
// module; the caller waits in `Atomics.wait`. Expected output: live Node 24.16.0 on the same lock
// (2026-12-30). Parity of the compile step: `modules/eval-composed-text-import`.
const MAIN = `import makeSynchronous from 'make-synchronous';
const attempt = (name, call) => {
  try { console.log(name + ' ' + call()); }
  catch (e) { console.log(name, 'threw', e.name, e.message.split(' imported from')[0].replace(process.cwd(), '.')); }
};
const fn = makeSynchronous(async (number) => {
  const { default: delay } = await import('delay');
  await delay(100);
  return number * 2;
});
attempt('readme', () => fn(2));
attempt('again', () => fn(21));
attempt('text', () => makeSynchronous("async () => (await import('./dep.mjs')).default")());
attempt('missing', () => makeSynchronous("async () => import('./nope.mjs')")());
`;
const OUTPUT = `readme 4
again 42
text dep
missing threw Error Cannot find module './nope.mjs'
`;

test('make-synchronous runs its README function, import() of a dependency included, as in Node', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const scenario = 'bu-make-synchronous';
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
      'main.mjs': MAIN,
      'dep.mjs': "export default 'dep';\n",
    };
    for (const [path, contents] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${path}`, contents);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const run = await execLine(page, 'node main.mjs');
    expect(run.out.replaceAll('\r\n', '\n')).toBe(OUTPUT);
    expect(run.exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
