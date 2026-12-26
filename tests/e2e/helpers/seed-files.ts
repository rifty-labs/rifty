import { writeFileSync } from 'node:fs';
import { type Page, type TestInfo, expect } from '@playwright/test';
import { outsideOrigin } from '../../outside-origin.ts';
import { runTerminalLineSettled, terminalHistoryExitCode } from './playground.ts';

/** Writes `content` under the shell's cwd. As one JSON: the dev server would transform a script. */
export async function seedFiles(page: Page, testInfo: TestInfo, content: Record<string, string>) {
  const file = testInfo.outputPath('files.json');
  writeFileSync(file, JSON.stringify(content));
  const line = `node -e "fetch('${outsideOrigin(new URL(page.url()).origin)}/@fs${file}').then((r)=>r.json()).then((files)=>{const fs=require('fs');for(const f in files){fs.mkdirSync(require('path').dirname(f),{recursive:true});fs.writeFileSync(f,files[f])}console.log('SEEDED')})"`;
  await runTerminalLineSettled(page, line, 60_000);
  expect(await terminalHistoryExitCode(page, line)).toBe(0);
}
