/**
 * The test suites of `better-sqlite3`, unedited, on its own `lib/` over rifty's addon (ADR-0743), in Node with
 * mocha. What fails there is listed by name in three groups (`refused.json`): WAL, native extensions, a file
 * descriptor in place of a name. A failure outside the list is red, and so is a name on it that passes.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, expect, it } from 'vitest';
import refused from './fixtures/better-sqlite3/refused.json' with { type: 'json' };

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const fixtures = here('./fixtures/better-sqlite3');
const assets = new URL('../../runtime-js/src/builtins/better-sqlite3/generated/', import.meta.url)
  .href;
// Outside the repo, whose `"type": "module"` would make these files ES modules.
const root = mkdtempSync(join(tmpdir(), 'better-sqlite3-suite-'));
const addon = join(root, 'addon.mjs');
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeAll(async () => {
  symlinkSync(here('../node_modules'), join(root, 'node_modules'));
  await build({
    entryPoints: [join(fixtures, 'addon.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: addon,
    banner: { js: `globalThis.__RIFTY_ASSETS_URL = ${JSON.stringify(assets)};` },
    logLevel: 'error',
  });
});

function killGroup(leader: number): void {
  try {
    process.kill(-leader, 'SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

/** 11.10.0 and 12.11.1 have the same tests. */
it.each([
  ['13.2.0', '13.2.0', 363],
  ['12.11.1', '12.11.1', 305],
  ['11.10.0', '12.11.1', 305],
] as const)(
  'better-sqlite3 %s passes its own tests but for WAL, extensions and file descriptors',
  async (version, tests, count) => {
    const cwd = join(root, version);
    cpSync(join(fixtures, version), cwd, { recursive: true });
    cpSync(join(fixtures, tests, 'test'), join(cwd, 'test'), { recursive: true });
    mkdirSync(join(cwd, 'build/Release'), { recursive: true });
    writeFileSync(join(cwd, 'build/Release/better_sqlite3.node'), '');
    const report = join(cwd, 'report.json');
    const mocha = spawn(
      process.execPath,
      [
        join(root, 'node_modules/mocha/bin/mocha.js'),
        ...['--exit', '--timeout=20000', '--reporter=json', `--reporter-option=output=${report}`],
      ],
      {
        cwd,
        env: { PATH: process.env.PATH, TMPDIR: root, NODE_OPTIONS: `--import ${addon}` },
        stdio: 'ignore',
        detached: true,
      },
    );
    await once(mocha, 'exit');
    // The programs of a test that failed before it ended them.
    if (mocha.pid !== undefined) killGroup(mocha.pid);
    const { stats, failures } = JSON.parse(readFileSync(report, 'utf8')) as {
      stats: { passes: number; pending: number };
      failures: { fullTitle: string }[];
    };
    const { wal, extension, descriptor } = refused;
    const expected = [...wal, ...extension, ...(version === '13.2.0' ? descriptor : [])].sort();
    expect(failures.map(({ fullTitle }) => fullTitle).sort()).toEqual(expected);
    expect(stats).toMatchObject({ passes: count - expected.length, pending: 0 });
  },
  60_000,
);
