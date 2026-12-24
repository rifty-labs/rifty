import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

// The Workbench prompt call over no-COI `runBin` stdin (piped there, as in this Node oracle): stdout
// and stdin no TTY, stdin without `setRawMode`, readline in line mode answering the written line.
// The answer comes by 'line', not `rl.question`: this host adds `\n` to every `process.stdout.write`,
// readline or not (`backlog/runtime-js/default-realm-stdout-console-sink`).
const source = `
  const s = process.stdin;
  console.log([!!process.stdout.isTTY, !!s.isTTY, 'setRawMode' in s].join(' '));
  const rl = require('readline').createInterface({ input: s, output: process.stdout });
  console.log('terminal ' + rl.terminal);
  console.log('Name?');
  rl.once('line', (a) => { console.log('ANSWER=' + JSON.stringify(a)); rl.close(); });
`;

test('readline.createInterface over process.stdin answers as Node with piped stdin', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  const native = spawnSync(process.execPath, ['-e', source], { input: 'abc\n', encoding: 'utf8' });
  expect(native.stdout).toBe('false false false\nterminal false\nName?\nANSWER="abc"\n');
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, source }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const binPath = '/rl/node_modules/.bin/prompt';
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../entry.cjs');\n");
        await sandbox.fs.writeFile('/rl/entry.cjs', source);
        let stdout = '';
        sandbox.runtime.on((event: { type: string; chunk?: string }) => {
          if (event.type !== 'stdout') return;
          stdout += event.chunk;
          // After the Interface exists.
          if (event.chunk?.includes('terminal false')) sandbox.runtime.writeStdin('abc\n');
        });
        const result = await sandbox.toolchain.runBin({ cwd: '/rl', binPath, args: [] });
        return { ...result, stdout };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd(), source },
  );
  expect(result).toEqual({ exitCode: native.status, stdout: native.stdout });
});

// The stock child entry lists the readline group (ADR-0616): a forked child reads lines with
// `readline` and with base's `FileHandle.readLines()`, as Node.
const parent = `
const fs = require('fs');
const child = require('child_process').fork(__dirname + '/child.cjs', [], { silent: true });
let stderr = '';
child.stderr.on('data', (chunk) => (stderr += chunk));
child.on('close', (code) => {
  const error = stderr.split('\\n').find((line) => /Error/.test(line));
  console.log('child ' + code + (error ? ' ' + error : ''));
  const out = __dirname + '/child.txt';
  console.log(fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : 'no child.txt');
});
`;
const child = `
const fs = require('fs');
(async () => {
  const out = [];
  const file = __dirname + '/lines.txt';
  const rl = require('readline').createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) out.push('readline ' + line);
  const handle = await require('fs/promises').open(file);
  for await (const line of handle.readLines()) out.push('readLines ' + line);
  fs.writeFileSync(__dirname + '/child.txt', out.join('\\n'));
})();
`;
const lines = 'alpha\r\nbeta\ngamma';

test("a forked child of the stock no-COI sandbox has readline and FileHandle.readLines, as Node's", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  const dir = mkdtempSync(join(tmpdir(), 'rifty-readline-child-'));
  writeFileSync(join(dir, 'parent.cjs'), parent);
  writeFileSync(join(dir, 'child.cjs'), child);
  writeFileSync(join(dir, 'lines.txt'), lines);
  const native = spawnSync(process.execPath, [join(dir, 'parent.cjs')], { encoding: 'utf8' });
  rmSync(dir, { recursive: true, force: true });
  expect(native.stdout).toBe(
    'child 0\nreadline alpha\nreadline beta\nreadline gamma\nreadLines alpha\nreadLines beta\nreadLines gamma\n',
  );
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, parent, child, lines }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        // A forked child's Worker goes through the Service Worker.
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const binPath = '/rc/node_modules/.bin/parent';
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../parent.cjs');\n");
        await sandbox.fs.writeFile('/rc/parent.cjs', parent);
        await sandbox.fs.writeFile('/rc/child.cjs', child);
        await sandbox.fs.writeFile('/rc/lines.txt', lines);
        let stdout = '';
        sandbox.runtime.on((event: { type: string; chunk?: string }) => {
          if (event.type === 'stdout') stdout += event.chunk;
        });
        const result = await sandbox.toolchain.runBin({ cwd: '/rc', binPath, args: [] });
        return { ...result, stdout };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd(), parent, child, lines },
  );
  expect(result).toEqual({ exitCode: native.status, stdout: native.stdout });
});
