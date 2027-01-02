/**
 * What live tools answered, for a test that compares rifty with them: run live where the host has the
 * versions of the record, else read from the record, never skipped. CI has another git and bash, so
 * there it is the record.
 *
 * To record: `tests/integration/live-tools/record.sh <test>`, a container of {@link TARGET}.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { afterAll } from 'vitest';

/**
 * The versions the project names (bash: ADR-0093; git, node, npm: docs/public/compat), and of the rest
 * those of CI's runner (ubuntu-24.04, image 20261129.29.1).
 */
const TARGET = {
  bash: '5.3.9(1)-release',
  dash: '0.5.12-6ubuntu5',
  git: '2.53.0',
  coreutils: '9.4',
  findutils: '4.9.0',
  node: 'v24.16.0',
  npm: '11.21.3',
};
type Tools = typeof TARGET;

/** uutils may stand at `timeout`. */
export const GNU_TIMEOUT = ['/usr/bin/gnutimeout', '/usr/bin/timeout'].find(
  (path) => existsSync(path) && says(path, '--version').includes('GNU'),
);
function says(command: string, ...args: string[]): string {
  return spawnSync(command, args, { encoding: 'utf8' }).stdout ?? '';
}
function hostTools(): Tools {
  const version = (text: string): string => /\d+\.\d+\S*/.exec(text)?.[0] ?? '';
  return {
    bash: version(says('bash', '--version')),
    // It tells no version itself.
    dash: says('dpkg-query', '-W', '-f=${Version}', 'dash'),
    git: version(says('git', '--version')),
    coreutils: GNU_TIMEOUT ? version(says(GNU_TIMEOUT, '--version')) : '',
    findutils: version(says('xargs', '--version')),
    node: process.version,
    npm: version(says('npm', '--version')),
  };
}

export const RECORD = process.env.RECORD_LIVE as 'live' | 'rifty' | undefined;

export interface Recorded<T> {
  readonly tools: Tools;
  readonly live: Record<string, T>;
  /** Where rifty answers otherwise, and what. */
  readonly differs?: Record<string, T>;
}

/**
 * `expected(key, live)`: what rifty has to answer, the live answer or the declared other one.
 * `RECORD_LIVE=rifty` writes the declared ones anew, from what `declare` is told.
 */
export function liveReadings<T>(file: string) {
  const recorded = JSON.parse(readFileSync(file, 'utf8')) as Recorded<T>;
  const host = hostTools();
  const read: Record<string, T> = {};
  const write = (next: Recorded<T>): void =>
    writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  if (RECORD === 'live') {
    if (!isDeepStrictEqual(host, TARGET))
      throw new Error(
        `a live record is of ${JSON.stringify(TARGET)}, here: ${JSON.stringify(host)}`,
      );
    afterAll(() => write({ ...recorded, tools: host, live: read }));
  }
  if (RECORD === 'rifty')
    afterAll(() => {
      const other = Object.entries(recorded.live).filter(
        ([key, live]) => key in read && !isDeepStrictEqual(read[key], live),
      );
      write({ ...recorded, differs: Object.fromEntries(other.map(([key]) => [key, read[key]!])) });
    });
  const here = RECORD === 'live' || isDeepStrictEqual(host, recorded.tools);
  const live = async (key: string, run: () => T | Promise<T>): Promise<T> => {
    if (here) {
      const answer = await run();
      if (RECORD === 'live') read[key] = answer;
      return answer;
    }
    const answer = recorded.live[key];
    if (answer === undefined) throw new Error(`no live record of ${key}`);
    return answer;
  };
  return {
    recorded,
    live,
    async expected(key: string, run: () => T | Promise<T>): Promise<T> {
      // Recorded even where rifty differs.
      const other = RECORD === 'live' ? undefined : recorded.differs?.[key];
      return other ?? (await live(key, run));
    },
    declare(key: string, answer: T): void {
      read[key] = answer;
    },
  };
}
