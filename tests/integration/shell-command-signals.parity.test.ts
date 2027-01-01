/**
 * Every signal a guest can send (`SIGNALS`, what `kill` takes), to each command that dies of its
 * program's signal (`inGroup`: git over a hook, npx), each way one comes: how the command ends and
 * whether git made its commit. Against `fixtures/shell-command-signals.json`:
 * - `live`: git 2.53 (C), npm 11's npx (a node), bash 5.3, GNU timeout 9.7. Recorded, for its time:
 *   `RECORD_SIGNALS=live pnpm exec vitest run <this file>`, minutes, one line at a time;
 * - `differs`: where rifty answers otherwise, and did on main 77e867be0e (`signals-that-end-a-command` in the
 *   backlog). It only shrinks; `RECORD_SIGNALS=rifty` writes it anew.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NotImplementedError, SIGNALS, type SignalName, signalName } from '@riftydev/io';
import { afterAll, describe, expect, it } from 'vitest';
import { type Row, outcome, signalWorld } from './shell-signal-world.ts';

const FIXTURE = join(import.meta.dirname, 'fixtures/shell-command-signals.json');
const RECORD = process.env.RECORD_SIGNALS as 'live' | 'rifty' | undefined;
type Readings = Record<string, string>;
const recorded = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { live: Readings; differs: Readings };

const COMMANDS = {
  git: { line: 'git commit -q -m next', hook: ['pre-commit', '#!/bin/bash\nexec node x.cjs\n'] },
  npx: { line: 'npx --no-install tool', bin: 'x' },
} as const;
/** The signal comes once the program says `UP`; it ends by itself with 9 that much later. */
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
    line: `${line} & until [ -f up ]; do sleep 0.05; done; kill -s ${signal.slice(3)} $!; wait $!`,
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
              const ms = live || way === 'pid' ? 1500 : 300;
              const x = [
                catches ? `process.on('${signal}', () => process.exit(0));` : '',
                `setTimeout(() => process.exit(9), ${ms});`,
                "require('fs').writeFileSync(process.cwd() + '/up', '');",
                "console.error('UP');\n",
              ].join('\n');
              const key = `${name}, ${signal}, ${way}, ${catches ? 'caught' : 'default'}`;
              return [key, { host: 'term', x, ...command, ...row(line, signal) }];
            }),
          ),
        ),
      ),
  );

const reading = async (row: Row, live: boolean): Promise<string> => {
  try {
    const { line, left } = await outcome(row, live);
    return `${line}, ${left.replace('log: ', '')}`;
  } catch (error) {
    if (live || !(error instanceof NotImplementedError)) throw error;
    return error.message;
  }
};

signalWorld();

describe.runIf(RECORD)('record', () => {
  const read: Readings = {};
  afterAll(() => {
    const own = (key: string) => read[key] !== recorded.live[key];
    const next =
      RECORD === 'live'
        ? { ...recorded, live: read }
        : {
            ...recorded,
            differs: Object.fromEntries(Object.entries(read).filter(([key]) => own(key))),
          };
    writeFileSync(FIXTURE, `${JSON.stringify(next, null, 2)}\n`);
  });
  (RECORD === 'live' ? it : it.concurrent).each(Object.entries(rows(RECORD === 'live')))(
    '%s',
    async (key, row) => {
      read[key] = await reading(row, RECORD === 'live');
    },
  );
});

describe.skipIf(RECORD)('each signal', () => {
  it('has its live reading', () => {
    expect(Object.keys(recorded.live)).toEqual(Object.keys(rows(false)));
  });
  it.concurrent.each(Object.entries(rows(false)))('%s', async (key, row) => {
    expect(await reading(row, false)).toBe(recorded.differs[key] ?? recorded.live[key]);
  });
});
