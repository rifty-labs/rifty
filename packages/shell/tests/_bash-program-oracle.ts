/**
 * What GNU bash 5.3.9 answers `bash-program.test.ts`, recorded (ADR-0093 frozen tier): another bash
 * answers some rows otherwise (5.2 calls the source of a `-c` function `environment`). A live 5.3
 * must still give the recorded answer. `RIFTY_CAPTURE_BASH=1` on such a machine records anew.
 */
import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect } from 'vitest';

type Answer = Pick<SpawnSyncReturns<string>, 'stdout' | 'stderr' | 'status' | 'signal'>;

const file = new URL('../fixtures/bash/bash-program-5.3.9.json', import.meta.url);
const recorded = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Answer>;
const version = spawnSync('bash', ['-c', 'echo "$BASH_VERSION"'], { encoding: 'utf8' }).stdout;
const live = version?.startsWith('5.3.') === true;

/** Recorded by account 1000. `env` is not part of a row's name: a row has one. */
export function bashAnswer(name: string, argv: readonly string[], env: Record<string, string>) {
  const key = JSON.stringify([name, ...argv]);
  if (live) {
    const { stdout, stderr, status, signal } = spawnSync(name, argv, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
    const now = { stdout, stderr, status, signal };
    if (process.env.RIFTY_CAPTURE_BASH) {
      recorded[key] = now;
      writeFileSync(file, `${JSON.stringify(recorded, null, 2)}\n`);
    }
    expect(now, 'the recorded answer').toEqual(answer(key));
  }
  return answer(key);
}

function answer(key: string): Answer {
  const row = recorded[key];
  if (!row) throw new Error(`no recorded answer: ${key}`);
  return { ...row, stdout: row.stdout.replaceAll('1000', String(process.getuid?.())) };
}
