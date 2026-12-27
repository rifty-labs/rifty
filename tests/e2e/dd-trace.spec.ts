import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { outsideOrigin } from '../outside-origin.ts';
import { DD_TRACE_FILES, DD_TRACE_LOCK, DD_TRACE_RUNS } from './fixtures/dd-trace.ts';
import {
  bootShell,
  openShellTerminal,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

// Workbench terminal (COI). The expected output is native Node's, checked in
// `no-coi/no-coi-dd-trace.spec.ts`.
test('dd-trace starts and tells a client from its proxies, in the terminal', async ({
  page,
  browserName,
}, testInfo) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(300_000);
  await bootShell(page);
  await openShellTerminal(page);
  const run = async (line: string, timeout = 60_000) => {
    await runTerminalLineSettled(page, line, timeout);
    expect([line, await terminalHistoryExitCode(page, line)]).toEqual([line, 0]);
  };
  await run('mkdir site && cd site');
  const manifest = `tests/registry-locks/${DD_TRACE_LOCK}/package.json`;
  const seed = testInfo.outputPath('files.json');
  writeFileSync(
    seed,
    JSON.stringify({ ...DD_TRACE_FILES, 'package.json': readFileSync(manifest, 'utf8') }),
  );
  await run(
    `node -e "fetch('${outsideOrigin(new URL(page.url()).origin)}/@fs${seed}').then((r)=>r.json()).then((files)=>{for(const f in files)require('fs').writeFileSync(f,files[f])})"`,
  );
  await seedRegistryScenario(page, DD_TRACE_LOCK);
  await run('npm install', 180_000);
  const reads: string[] = [];
  page.context().on('request', (request) => {
    if (request.url().includes('/node-sockets.js')) reads.push(request.url());
  });

  for (const [line, output] of DD_TRACE_RUNS) {
    // By a file: the terminal wraps a line at its width.
    await run(`${line} > out.txt 2>&1`, 120_000);
    await run(
      `node -e "console.log('OUT['+encodeURIComponent(require('fs').readFileSync('out.txt','utf8'))+']')"`,
    );
    const buffer = (await terminalBuffer(page)).replaceAll(/\s+/gu, '');
    const text = buffer.slice(buffer.lastIndexOf('OUT[') + 4).split(']')[0] as string;
    expect([line, decodeURIComponent(text)]).toEqual([line, output]);
    // `import.mjs`, the first, uses `net` alone.
    expect([line, reads.length > 0]).toEqual([line, line !== 'node import.mjs']);
  }
});
