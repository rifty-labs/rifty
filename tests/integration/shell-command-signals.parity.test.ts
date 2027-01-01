/**
 * Every signal a guest can send (`SIGNALS`, what `kill` takes), to each command that dies of its
 * program's signal (`inGroup`: git over a hook, npx), each way one comes: how the command ends and
 * whether git made its commit. Against `fixtures/shell-command-signals.json`:
 * - `live`: the live tools, always the record (live-readings.ts): minutes, one line at a time;
 * - `differs`: where rifty answers otherwise, and did on main 77e867be0e (backlog item
 *   `signals-that-end-a-command`). It only shrinks; `RECORD_LIVE=rifty` writes it anew.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NotImplementedError, SIGNALS, type SignalName, signalName } from '@riftydev/io';
import { afterAll, describe, expect, it } from 'vitest';
import { RECORD, liveReadings } from './live-readings.ts';
import { type Row, outcome, signalWorld } from './shell-signal-world.ts';

const FIXTURE = join(import.meta.dirname, 'fixtures/shell-command-signals.json');
const { recorded, live } = liveReadings<string>(FIXTURE);
const differs = recorded.differs ?? {};

const COMMANDS = {
  git: { line: 'git commit -q -m next', hook: ['pre-commit', '#!/bin/bash\nexec node x.cjs\n'] },
  npx: { line: 'npx --no-install tool', bin: 'x' },
} as const;
/** The signal comes once the program says `UP`; not ended by it, that ends with 9 (a job's: after `go`). */
const WAYS: Record<string, (line: string, signal: SignalName) => Omit<Row, 'host'>> = {
  // To the line's group.
  group: (line, signal) => ({ line, signal }),
  // `timeout`'s own time is up: that is a SIGALRM to it.
  timeout: (line, signal) => ({
    line: `timeout --foreground --preserve-status -s ${signal} 60 ${line}`,
    signal: 'SIGALRM',
    pid: true,
  }),
  // To the command alone, a job.
  pid: (line, signal) => ({
    line: `${line} & until [ -f up ]; do sleep 0.05; done; kill -s ${signal.slice(3)} $!; touch go; wait $!`,
    at: 'none',
  }),
};

const rows = (live: boolean): Record<string, Row> =>
  Object.fromEntries(
    (Object.keys(SIGNALS) as SignalName[])
      // One name of each. SIGKILL and SIGSTOP are no process's to answer, and a stopped line stays so.
      .filter(
        (signal) =>
          signalName(SIGNALS[signal]) === signal && signal !== 'SIGKILL' && signal !== 'SIGSTOP',
      )
      .flatMap((signal) =>
        Object.entries(COMMANDS).flatMap(([name, { line, ...command }]) =>
          Object.entries(WAYS).flatMap(([way, row]) =>
            [true, false].map((catches): [string, Row] => {
              const end = `setTimeout(() => process.exit(9), ${live ? 1500 : 300});`;
              const x = [
                catches ? `process.on('${signal}', () => process.exit(0));` : '',
                "const fs = require('fs'), at = process.cwd();",
                way === 'pid'
                  ? `const t = setInterval(() => { if (fs.existsSync(at + '/go')) { clearInterval(t); ${end} } }, 20);`
                  : end,
                "fs.writeFileSync(at + '/up', '');",
                "console.error('UP');\n",
              ].join('\n');
              const key = `${name}, ${signal}, ${way}, ${catches ? 'caught' : 'default'}`;
              return [key, { host: 'term', x, ...command, ...row(line, signal) }];
            }),
          ),
        ),
      ),
  );

/** How it ended and the last commit; a named refusal by its name, whatever status came of it. */
const reading = async (row: Row, live: boolean): Promise<string> => {
  try {
    const { line, left, stderr } = await outcome(row, live);
    const refused = stderr.find((text) => text.includes('Not implemented: '));
    if (refused) return refused;
    return `${line}, ${left.replace('log: ', '')}${stderr.includes('UP') ? '' : ', not started'}`;
  } catch (error) {
    if (live || !(error instanceof NotImplementedError)) throw error;
    return error.message;
  }
};

signalWorld();

describe.runIf(RECORD === 'live')('record', () => {
  it.each(Object.entries(rows(true)))('%s', async (key, row) => {
    await live(key, () => reading(row, true));
  });
});

describe.runIf(RECORD === 'rifty')('record', () => {
  const read: Record<string, string> = {};
  afterAll(() => {
    const own = Object.keys(recorded.live).filter((key) => read[key] !== recorded.live[key]);
    const next = { ...recorded, differs: Object.fromEntries(own.map((key) => [key, read[key]])) };
    writeFileSync(FIXTURE, `${JSON.stringify(next, null, 2)}\n`);
  });
  it.concurrent.each(Object.entries(rows(false)))('%s', async (key, row) => {
    read[key] = await reading(row, false);
  });
});

describe.skipIf(RECORD)('each signal', () => {
  it('has its live reading', () => {
    expect(Object.keys(recorded.live)).toEqual(Object.keys(rows(false)));
  });
  it.concurrent.each(Object.entries(rows(false)))('%s', async (key, row) => {
    expect(await reading(row, false)).toBe(differs[key] ?? recorded.live[key]);
  });
});
