import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { outsideOrigin } from '../outside-origin.ts';
import { DOMAIN_FILES, DOMAIN_LOCK, DOMAIN_RUNS, plainOutput } from './fixtures/domain-packages.ts';
import {
  bootShell,
  openShellTerminal,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

// Workbench terminal (COI). The expected output is native Node's, checked in
// `no-coi/no-coi-domain-packages.spec.ts`.
test('gulp 5 builds and reports a failing task, hapi 16 answers 500, raven 2 keeps its context, in the terminal', async ({
  page,
  browserName,
}, testInfo) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(300_000);
  await bootShell(page);
  await openShellTerminal(page);
  const run = async (line: string, exitCode = 0, timeout = 60_000) => {
    await runTerminalLineSettled(page, line, timeout);
    expect([line, await terminalHistoryExitCode(page, line)]).toEqual([line, exitCode]);
  };
  await run('mkdir site && cd site');
  const manifest = `tests/registry-locks/${DOMAIN_LOCK}/package.json`;
  const seed = testInfo.outputPath('files.json');
  writeFileSync(
    seed,
    JSON.stringify({ ...DOMAIN_FILES, 'package.json': readFileSync(manifest, 'utf8') }),
  );
  await run(
    `node -e "fetch('${outsideOrigin(new URL(page.url()).origin)}/@fs${seed}').then((r)=>r.json()).then((files)=>{const fs=require('fs'),path=require('path');for(const f in files){fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,files[f])}})"`,
  );
  await seedRegistryScenario(page, DOMAIN_LOCK);
  await run('npm install', 0, 180_000);

  for (const [line, exitCode, output] of DOMAIN_RUNS) {
    // By a file: the terminal wraps a line at its width.
    await run(`${line} > out.txt 2>&1`, exitCode, 120_000);
    await run(
      `node -e "console.log('OUT['+encodeURIComponent(require('fs').readFileSync('out.txt','utf8'))+']')"`,
    );
    const buffer = (await terminalBuffer(page)).replaceAll(/\s+/gu, '');
    const text = buffer.slice(buffer.lastIndexOf('OUT[') + 4).split(']')[0] as string;
    const cwd = '/home/project/site';
    expect([line, plainOutput(decodeURIComponent(text), cwd)]).toEqual([line, output]);
  }
});
