import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { FD_AT_EXIT } from '../browser-unit/fixtures/worker-thread-fd-programs.ts';
import {
  bootShell,
  expectTerminalContains,
  openShellTerminal,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

// The usual pino program: it logs and ends, nobody calls `transport.end()`. The transport's thread
// writes to fd 1 while the main thread blocks in pino's `'exit'` listener.
// `require.resolve`: pino finds a bare `pino-pretty` through `CallSite#getFileName()` (#1078).
const LOG = `const pino = require('pino');
const [target, end, tag] = process.argv.slice(2);
const transport = pino.transport(
  target === 'file'
    ? { target: 'pino/file' }
    : { target: require.resolve('pino-pretty'), options: { colorize: false, ignore: 'pid,hostname,time' } },
);
const log = pino({ base: null, timestamp: false }, transport);
console.log(tag, 'start');
for (let i = 0; i < 3; i++) log.info(tag + ' line ' + i);
log.fatal(tag + ' last line');
if (end === 'exit') process.exit(3);
if (end === 'throw') throw new Error('boom');
`;

// Live Node 24.16.0, 6 of 6 runs of each: every line, in this order, and this exit code.
const ENDS = { none: 0, exit: 3, throw: 1 } as const;
const linesOf = (target: string, tag: string): string[] => [
  `${tag} start`,
  ...['line 0', 'line 1', 'line 2', 'last line'].map((text, i) => {
    const fatal = i === 3;
    return target === 'file'
      ? `{"level":${fatal ? 60 : 30},"msg":"${tag} ${text}"}`
      : `${fatal ? 'FATAL' : 'INFO'}: ${tag} ${text}`;
  }),
];

const CHECK = `const { deepStrictEqual } = require('node:assert');
const { readFileSync } = require('node:fs');
const written = JSON.parse(readFileSync('written.json', 'utf8'));
const read = Object.keys(written).map((name) => [name, readFileSync(name + '.txt', 'utf8')]);
deepStrictEqual(Object.fromEntries(read), written);
console.log('checked', read.length);
`;

test('a pino program that just ends, exits or throws prints every line its transport took', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'worker_threads need COI — chromium only');
  test.setTimeout(400_000);
  await bootShell(page);
  await openShellTerminal(page);

  const run = async (line: string, exitCode = 0, timeout = 60_000) => {
    await runTerminalLineSettled(page, line, timeout);
    const code = await terminalHistoryExitCode(page, line);
    const shown = code === exitCode ? '' : (await terminalBuffer(page)).slice(-3_000);
    expect(code, `${line}\n${shown}`).toBe(exitCode);
  };
  const write = (file: string, text: string) => {
    const body = JSON.stringify(text)
      .slice(1, -1)
      .replaceAll('\\"', '"')
      .replaceAll('%', '%%')
      .replaceAll("'", "'\\''");
    return `printf '${body}' > ${file}`;
  };
  const locked = await seedRegistryScenario(page, 'e2e-pino', {
    'package-lock.json': 'registry-lock.json',
  });
  await run('rm -rf node_modules package-lock.json');
  await run(
    write('package.json', readFileSync('tests/registry-locks/e2e-pino/package.json', 'utf8')),
  );
  await run(write('log.js', LOG));
  await run(write('fd.js', FD_AT_EXIT));
  if (locked) await run('mv registry-lock.json package-lock.json');
  await run('npm install', 0, 300_000);

  const written: Record<string, string> = { fd: 'main 1\nmain 2\nthread write\nmain 3 true\n' };
  await run('node fd.js write exit > fd.txt', 3);
  for (const target of ['pretty', 'file'])
    for (const [end, code] of Object.entries(ENDS)) {
      const tag = `${target}-${end}`;
      await run(`node log.js ${target} ${end} ${tag}`, code);
      for (const line of linesOf(target, tag)) await expectTerminalContains(page, line, 10_000);
      await run(`node log.js ${target} ${end} ${tag} > ${tag}.txt`, code);
      written[tag] = `${linesOf(target, tag).join('\n')}\n`;
    }
  // A redirect holds the program's fd 1 whole: also the order, and nothing twice.
  await run(write('written.json', JSON.stringify(written)));
  await run(write('check.js', CHECK));
  await run('node check.js');
  await expectTerminalContains(page, `checked ${Object.keys(written).length}`, 10_000);
});
