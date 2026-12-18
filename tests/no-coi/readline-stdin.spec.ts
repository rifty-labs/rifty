import { spawnSync } from 'node:child_process';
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
