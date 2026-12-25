import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { registryLock } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  readOwnerFile,
  writeOwnerFile,
} from './fixtures.ts';

// synckit's bridge (ADR-0653): `Atomics.wait` on a Worker, then `receiveMessageOnPort`. Expected
// texts: live Node 24.16.0 on the same lock (2026-12-23), its project directory as `/home/project`.
const GREET = `import { runAsWorker } from 'synckit';
runAsWorker(async (what) => {
  if (what === 'fail') throw Object.assign(new TypeError('no such ' + what), { code: 'E_WHAT' });
  if (what === 'never') await new Promise(() => setInterval(() => {}, 1000));
  if (what === 'big') return 'x'.repeat(5e6);
  return { hello: what, at: new Date(0), map: new Map([[1, 'one']]) };
});
`;
const FILES = {
  'eslint.config.mjs': `import prettier from 'eslint-plugin-prettier/recommended';
export default [prettier, { rules: { 'no-var': 'error' } }];
`,
  'src/bad.js': `var   answer = {a:1,
  'b':  2}
export default function f( x ){ return x+answer.a }
`,
  'src/good.js': 'export const ok = 1;\n',
  'greet.mjs': GREET,
  'never.mjs': GREET,
  'crash.mjs': "throw new Error('crashed while loading');\n",
  'sync.mjs': `import { createSyncFn } from 'synckit';
const file = (name) => new URL(name, import.meta.url).pathname;
const greet = createSyncFn(file('greet.mjs'), { timeout: 60000 });
const attempt = (name, call) => {
  try { console.log(name, call()); } catch (e) { console.log(name, 'threw', e.name, e.code, e.message); }
};
attempt('one', () => { const { hello, at, map } = greet('one'); return [hello, at.getTime(), map.get(1)].join(); });
attempt('fail', () => greet('fail'));
attempt('big', () => greet('big').length);
attempt('after', () => greet('after').hello);
const never = createSyncFn(file('never.mjs'), { timeout: 700 });
attempt('never', () => never('never'));
const crash = createSyncFn(file('crash.mjs'));
attempt('crash', () => crash());
`,
};
const REPORT = `
/home/project/src/bad.js
  1:1   error  Unexpected var, use let or const instead                                no-var
  1:5   error  Replace \`··answer·=·{a:1,⏎··'b':··2}\` with \`answer·=·{·a:·1,·b:·2·};\`   prettier/prettier
  3:27  error  Replace \`·x·){·return·x+answer.a·\` with \`x)·{⏎··return·x·+·answer.a;⏎\`  prettier/prettier

✖ 3 problems (3 errors, 0 warnings)
  3 errors and 0 warnings potentially fixable with the \`--fix\` option.
`;
const FIXED = `let answer = { a: 1, b: 2 };
export default function f(x) {
  return x + answer.a;
}
`;
const SYNC = `one one,0,one
fail threw TypeError E_WHAT no such fail
big 5000000
after after
never threw Error undefined Internal error: Atomics.wait() failed: timed-out
crash threw Error undefined crashed while loading
`;
const text = (out: string): string => stripVTControlCharacters(out).replaceAll('\r\n', '\n').trim();

test('eslint-plugin-prettier reports and fixes; synckit answers, throws, times out', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const scenario = 'bu-eslint-plugin-prettier';
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: scenario, persistence: 'ephemeral', hiddenEmptyBoot: true });
  try {
    const manifest = readFileSync(
      new URL(`../registry-locks/${scenario}/package.json`, import.meta.url),
      'utf8',
    );
    const lock = registryLock(scenario);
    const files = {
      ...FILES,
      'package.json': manifest,
      ...(lock === undefined ? {} : { 'package-lock.json': lock }),
    };
    for (const [path, contents] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${path}`, contents);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);

    const sync = await execLine(page, 'node sync.mjs');
    expect(text(sync.out)).toBe(SYNC.trim());
    expect(sync.exit).toBe(0);

    const report = await execLine(page, 'npx eslint src');
    expect(text(report.out)).toBe(REPORT.trim());
    expect(report.exit).toBe(1);
    const fix = await execLine(page, 'npx eslint --fix src');
    expect(text(fix.out)).toBe('');
    expect(fix.exit).toBe(0);
    expect((await readOwnerFile(page, '/scratch/src/bad.js')).text).toBe(FIXED);
  } finally {
    await closeOwner(page);
  }
});
