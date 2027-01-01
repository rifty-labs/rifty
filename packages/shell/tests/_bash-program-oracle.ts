/**
 * What GNU bash 5.3.9 answers `bash-program.test.ts`, recorded (ADR-0093 frozen tier): another bash
 * answers some rows otherwise (5.2 calls the source of a `-c` function `environment`). A live 5.3
 * must still give the recorded answer. `RIFTY_CAPTURE_BASH=1` on such a machine records anew.
 */
import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';

type Answer = Pick<SpawnSyncReturns<string>, 'stdout' | 'stderr' | 'status' | 'signal'> & {
  readonly files?: Record<string, string | null>;
};
/** A run's own directory, rifty's `/work`: each name's content before (`null`: none). */
export type Files = Readonly<Record<string, string | null>>;

const file = new URL('../fixtures/bash/bash-program-5.3.9.json', import.meta.url);
const recorded = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Answer>;
const version = spawnSync('bash', ['-c', 'echo "$BASH_VERSION"'], { encoding: 'utf8' }).stdout;
const live = version?.startsWith('5.3.') === true;

/**
 * Recorded by account 1000. `env` is not part of a row's name: a row has one; a row with `files`
 * runs in a directory of them, named with its `env`, and answers their content after. There `/work`
 * in `env` and `argv` is that directory.
 */
export function bashAnswer(
  name: string,
  argv: readonly string[],
  env: Record<string, string>,
  files?: Files,
) {
  const key = JSON.stringify(files ? [name, ...argv, env, files] : [name, ...argv]);
  if (live) {
    const now = files ? inDirectory(name, argv, env, files) : run(name, argv, env);
    if (process.env.RIFTY_CAPTURE_BASH) {
      recorded[key] = now;
      writeFileSync(file, `${JSON.stringify(recorded, null, 2)}\n`);
    }
    expect(now, 'the recorded answer').toEqual(answer(key));
  }
  return answer(key);
}

function run(name: string, argv: readonly string[], env: Record<string, string>, cwd?: string) {
  const { stdout, stderr, status, signal } = spawnSync(name, argv, {
    env,
    ...(cwd === undefined ? {} : { cwd }),
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  return { stdout, stderr, status, signal };
}

function inDirectory(
  name: string,
  argv: readonly string[],
  env: Record<string, string>,
  files: Files,
): Answer {
  const cwd = mkdtempSync(join(tmpdir(), 'bash-program-'));
  const here = (text: string) => text.replaceAll('/work', cwd);
  try {
    for (const [each, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, each)), { recursive: true });
      if (text !== null) writeFileSync(join(cwd, each), text);
    }
    const own = Object.fromEntries(Object.entries(env).map(([key, value]) => [key, here(value)]));
    const { stdout, stderr, ...end } = run(name, argv.map(here), own, cwd);
    const after = (each: string) => {
      try {
        return readFileSync(join(cwd, each), 'utf8');
      } catch {
        return null;
      }
    };
    const at = (text: string) => text.replaceAll(cwd, '/work');
    return {
      stdout: at(stdout),
      stderr: at(stderr),
      ...end,
      files: Object.fromEntries(Object.keys(files).map((each) => [each, after(each)])),
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function answer(key: string): Answer {
  const row = recorded[key];
  if (!row) throw new Error(`no recorded answer: ${key}`);
  return { ...row, stdout: row.stdout.replaceAll('1000', String(process.getuid?.())) };
}

/**
 * The same tier for another test's rows, recorded in `fixture` by key: `now()` is this machine's
 * answer, asserted to be the recorded one where bash is 5.3 (`itsBash`: another recording's) and
 * `also` holds (the row's other programs are the recording's), and recorded anew there under
 * `RIFTY_CAPTURE_BASH=1`.
 */
export function recordedAnswers<T>(fixture: URL, itsBash = live) {
  const rows = JSON.parse(readFileSync(fixture, 'utf8')) as Record<string, T>;
  return (key: string, now: () => T, also = true): T => {
    if (itsBash && also) {
      const answer = now();
      if (process.env.RIFTY_CAPTURE_BASH) {
        rows[key] = answer;
        writeFileSync(fixture, `${JSON.stringify(rows, null, 2)}\n`);
      }
      expect.soft(answer, `the recorded answer: ${key}`).toEqual(rows[key]);
    }
    if (!Object.hasOwn(rows, key)) throw new Error(`no recorded answer: ${key}`);
    return rows[key]!;
  };
}
