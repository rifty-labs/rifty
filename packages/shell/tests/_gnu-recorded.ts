/**
 * Reference rows of real bash/dash/coreutils/grep/findutils/git, recorded with their versions
 * (`fixtures/<name>/linux.json`): the version the project names (bash 5.3.9, ADR-0093; git 2.53,
 * compat/git.md), else CI's (ubuntu-24.04 runner image 20261129.29: coreutils 9.4, findutils 4.9.0,
 * grep 3.11, dash 0.5.12). A row runs live where every tool it names prints the recorded version, and then
 * must equal the recording (a stale one reds); elsewhere the recording (CI: bash 5.2.21; Ubuntu
 * 26.04: coreutils 9.7 / uutils 0.10 — traps shell-oracle-local-reds).
 *
 * Re-record: `RIFTY_RECORD_GNU=1` records the rows whose tools are the versions below and keeps the
 * rest as recorded; a row kept from another version than below is dropped. Bash/coreutils rows: CI's
 * userland with bash 5.3.9 (glibc <= 2.39) as its bash:
 *   docker run --rm --network none --user "$(id -u):$(id -g)" -e RIFTY_RECORD_GNU=1 -e HOME=/tmp \
 *     -v "$PWD:$PWD" -w "$PWD" -v "$(dirname "$(dirname "$(command -v node)")"):/node:ro" \
 *     -v /path/to/bash-5.3.9:/usr/bin/bash:ro ubuntu:24.04 \
 *     /node/bin/node node_modules/vitest/vitest.mjs run packages/shell/tests/<file> -t '^(?!git |.* git )'
 * git rows: the same `vitest run` without `-t`, on a host with bash 5.3.9 and git 2.53.0.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { afterAll, expect } from 'vitest';

const COREUTILS = [
  'basename',
  'cat',
  'cp',
  'dirname',
  'env',
  'head',
  'ln',
  'ls',
  'mkdir',
  'mv',
  'realpath',
  'rm',
  'tail',
  'touch',
  'wc',
];
const VERSIONS: Readonly<Record<string, string>> = {
  bash: 'GNU bash, version 5.3.9(1)-release (x86_64-pc-linux-gnu)',
  git: 'git version 2.53.0',
  find: 'find (GNU findutils) 4.9.0',
  grep: 'grep (GNU grep) 3.11',
  sh: 'dash 0.5.12-6ubuntu5',
  which: 'debianutils 5.17build1',
  ...Object.fromEntries(COREUTILS.map((tool) => [tool, `${tool} (GNU coreutils) 9.4`])),
};
const TOOLS = Object.keys(VERSIONS).filter((tool) => tool !== 'bash');

const ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const firstLine = (file: string, args: readonly string[]): string =>
  (spawnSync(file, args, { env: ENV, encoding: 'utf8' }).stdout ?? '').split('\n')[0] ?? '';
/** `sh` (dash) and `which` (debianutils) print no version: their package's. */
const PACKAGES: Readonly<Record<string, string>> = { sh: 'dash', which: 'debianutils' };
const version = (tool: string): string => {
  const pkg = PACKAGES[tool];
  if (pkg === undefined) return firstLine(tool, ['--version']);
  return `${pkg} ${firstLine('dpkg-query', ['-W', '-f', '${Version}', pkg])}`;
};

/** bash and every tool in a command position of the line (after `&&`, `|`, `;`, `(`, `env`, `A=1`). */
const toolsOf = (command: string): readonly string[] => [
  'bash',
  ...TOOLS.filter((tool) =>
    new RegExp(`(^|[;&|(])\\s*(env\\s+|\\w+=\\S*\\s+)*${tool}(\\s|$)`, 'u').test(command),
  ),
];

interface Recording<Row> {
  readonly recorded: Readonly<Record<string, string>>;
  readonly rows: Readonly<Record<string, Row>>;
}

export interface GnuReference<Row> {
  /** The reference row of `command` (`context`: which tree), live or recorded (see the header). */
  readonly row: (command: string, live: () => Row, context?: string) => Row;
  /** For titles: `bash 5.3.9, coreutils 9.4`. */
  readonly named: string;
}

/** `stable`: the part of a row the tools answer the same on every run (default: all of it). */
export function gnuRecorded<Row>(
  fixture: string,
  stable: (row: Row) => unknown = (row) => row,
): GnuReference<Row> {
  const file = new URL(`../fixtures/${fixture}/linux.json`, import.meta.url);
  const host = new Map<string, string>();
  const hostVersion = (tool: string): string => {
    if (!host.has(tool)) host.set(tool, version(tool));
    return host.get(tool)!;
  };
  const recording = JSON.parse(readFileSync(file, 'utf8')) as Recording<Row>;
  // Recording: a row taken from another version never stays under the new versions.
  const rows: Record<string, Row> = Object.fromEntries(
    Object.entries(recording.rows).filter(([key]) =>
      toolsOf(key).every((tool) => recording.recorded[tool] === VERSIONS[tool]),
    ),
  );
  const recordingMode = process.env.RIFTY_RECORD_GNU === '1';
  if (recordingMode) {
    afterAll(() => {
      const sorted = Object.fromEntries(Object.entries(rows).sort(([a], [b]) => (a < b ? -1 : 1)));
      writeFileSync(file, `${JSON.stringify({ recorded: VERSIONS, rows: sorted }, null, 2)}\n`);
    });
  }
  const row = (command: string, live: () => Row, context = ''): Row => {
    const key = context === '' ? command : `${command} ${context}`;
    const tools = toolsOf(command);
    if (recordingMode) {
      // Another version never records: the row keeps what it had.
      if (tools.every((tool) => hostVersion(tool) === VERSIONS[tool])) {
        const got = live();
        const had = rows[key];
        if (had === undefined || !isDeepStrictEqual(stable(got), stable(had))) rows[key] = got;
      }
      if (rows[key] === undefined) throw new Error(`${key}: no host of the recorded versions yet`);
      return rows[key];
    }
    const recorded = recording.rows[key];
    if (recorded === undefined) throw new Error(`${key}: not recorded in ${file.pathname}`);
    if (!tools.every((tool) => hostVersion(tool) === recording.recorded[tool])) return recorded;
    const got = live();
    expect(stable(got), `live row equals the recording: ${key}`).toEqual(stable(recorded));
    return got;
  };
  const named = recordingMode ? VERSIONS : recording.recorded;
  const bash = /version ([\d.]+)/u.exec(named.bash!)?.[1];
  const coreutils = /([\d.]+)$/u.exec(named.cp!)?.[1];
  return { row, named: `bash ${bash}, coreutils ${coreutils}` };
}
