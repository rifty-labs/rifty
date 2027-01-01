import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLock } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// make-synchronous 3 by its README: the wrapped function loads a dependency with `import()`. The
// package compiles the function's text with `code => eval(code)` in its `{ eval: true }` Worker
// module; the caller waits in `Atomics.wait`. Expected output: live Node 24.16.0 on the same lock
// (2026-12-30). Parity of the compile step: `modules/eval-composed-text-import`.
const README = `async (number) => {
  const { default: delay } = await import('delay');
  await delay(100);
  return number * 2;
}`;
const MAIN = `import makeSynchronous from 'make-synchronous';
const attempt = (name, call) => {
  try { console.log(name + ' ' + call()); }
  catch (e) { console.log(name, 'threw', e.name, e.message.split(' imported from')[0].replace(process.cwd(), '.')); }
};
const fn = makeSynchronous(${README});
attempt('readme', () => fn(2));
attempt('again', () => fn(21));
const text = makeSynchronous(${JSON.stringify(README)});
attempt('readme text', () => text(2));
attempt('readme text again', () => text(21));
attempt('text', () => makeSynchronous("async () => (await import('./dep.mjs')).default")());
attempt('missing', () => makeSynchronous("async () => import('./nope.mjs')")());
`;
const NODE = `readme 4
again 42
readme text 4
readme text again 42
text dep
missing threw Error Cannot find module './nope.mjs'
`;
// Declared: the function's text holds rifty's name for `import`, which the Worker's module lacks
// (`docs/backlog/runtime-js/import-in-function-source-text.md`). Red once that item lands.
const OUTPUT = NODE.replace(
  'readme 4\nagain 42\n',
  'readme threw ReferenceError __import is not defined\nagain threw ReferenceError __import is not defined\n',
);

test('make-synchronous runs a function given as text that imports a dependency, as in Node', async ({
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
