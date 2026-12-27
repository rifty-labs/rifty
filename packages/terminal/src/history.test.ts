import { describe, expect, it } from 'vitest';
import {
  TERMINAL_HISTORY_PATH,
  type TerminalHistoryFs,
  type TerminalHistoryRecord,
  type TerminalHistoryVfs,
  addTerminalHistoryRecord,
  loadTerminalHistory,
  loadTerminalHistoryAsync,
  saveTerminalHistory,
  saveTerminalHistoryAsync,
  searchTerminalHistory,
} from './history.ts';

const baseRecord: TerminalHistoryRecord = {
  command: 'echo one',
  cwd: '/workspace',
  mode: 'dev',
  sessionId: 'session-1',
  startedAt: '2026-06-09T20:00:00.000Z',
  finishedAt: '2026-06-09T20:00:00.010Z',
  durationMs: 10,
  exitCode: 0,
};

function record(command: string, startedAt: string, exitCode = 0): TerminalHistoryRecord {
  return { ...baseRecord, command, startedAt, finishedAt: startedAt, exitCode };
}

function fakeFs(): TerminalHistoryFs {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set(['/']);
  return {
    existsSync: (path) => files.has(path) || dirs.has(path),
    readFileBytesSync: (path) => {
      const bytes = files.get(path);
      if (!bytes) throw new Error(`ENOENT ${path}`);
      return bytes;
    },
    writeFileSync: (path, data) => {
      files.set(path, data);
    },
    mkdirSync: (path) => {
      dirs.add(path);
    },
  };
}

function fakeVfs(): TerminalHistoryVfs {
  const fs = fakeFs();
  return {
    readFile: async (path) => fs.readFileBytesSync(path),
    writeFile: async (path, data) => fs.writeFileSync(path, data),
    mkdir: async (path, options) => fs.mkdirSync(path, options),
  };
}

describe('terminal history store', () => {
  it.each([
    'npm i --//own.test/:_authToken=S3cret x',
    'npm i --//own.test/:_authToken S3cret x',
    'npm i "--//own.test/:_authToken=S3c ret"',
    'npm i --"//own.test/:_authToken"=S3cret',
    `npm i --_password='S3cret S3cret' x`,
    'npm config set //own.test/:_authToken=S3cret',
    'npm set //own.test/:_auth S3cret',
    'env npm_config_//own.test/:_auth="S3cret" npm i',
    'NPM_CONFIG__AUTH=S3cret npm i',
    'git clone https://joe:S3cret@own.test/a',
    'git clone https://S3cret@own.test/a',
    'npm i --registry http://joe@corp.test:S3cret@own.test/',
    'npm i --registry http://joe:a/S3cret@own.test/',
  ])('a line that may hold a key is not kept: %s', (command) => {
    const fs = fakeFs();
    const other = record('npm i', baseRecord.startedAt);
    saveTerminalHistory(fs, [record(command, baseRecord.startedAt), other]);
    expect(new TextDecoder().decode(fs.readFileBytesSync(TERMINAL_HISTORY_PATH))).not.toContain(
      'S3c',
    );
    expect(loadTerminalHistory(fs).map((item) => item.command)).toEqual(['npm i']);
  });

  it.each([
    'npm i a@1 --registry http://own.test/a@b',
    'curl http://localhost:3000/@vite/client',
    'npm i @acme/a@1',
    'git clone git@own.test:a/b',
  ])('any other is: %s', (command) => {
    const fs = fakeFs();
    saveTerminalHistory(fs, [record(command, baseRecord.startedAt)]);
    expect(loadTerminalHistory(fs)[0]?.command).toBe(command);
  });

  it('loads empty history when the file is absent or malformed', () => {
    const fs = fakeFs();
    expect(loadTerminalHistory(fs)).toEqual([]);
    fs.mkdirSync('/workspace/.rifty', { recursive: true });
    fs.writeFileSync(TERMINAL_HISTORY_PATH, new TextEncoder().encode('{ nope'));
    expect(loadTerminalHistory(fs)).toEqual([]);
  });

  it('saves records under /workspace/.rifty and loads them back newest first', () => {
    const fs = fakeFs();
    const records = [
      record('npm test', '2026-06-09T20:02:00.000Z'),
      record('ls src', '2026-06-09T20:01:00.000Z'),
    ];
    saveTerminalHistory(fs, records);
    expect(loadTerminalHistory(fs)).toEqual(records);
  });

  it('round-trips through an async VFS store', async () => {
    const fs = fakeVfs();
    const records = [record('npm test', '2026-06-09T20:02:00.000Z')];
    await saveTerminalHistoryAsync(fs, records);
    expect(await loadTerminalHistoryAsync(fs)).toEqual(records);
  });

  it('adds non-empty records and truncates to the limit', () => {
    const records = addTerminalHistoryRecord(
      [record('old', '2026-06-09T20:01:00.000Z')],
      record('new', '2026-06-09T20:02:00.000Z'),
      1,
    );
    expect(records.map((item) => item.command)).toEqual(['new']);
    expect(addTerminalHistoryRecord(records, record('   ', '2026-06-09T20:03:00.000Z'))).toEqual(
      records,
    );
  });

  it('searches command/cwd/mode newest first', () => {
    const records = [
      record('npm test', '2026-06-09T20:03:00.000Z', 1),
      record('ls src', '2026-06-09T20:02:00.000Z'),
      { ...record('cat package.json', '2026-06-09T20:01:00.000Z'), cwd: '/tmp' },
    ];
    expect(searchTerminalHistory(records, 'npm')).toEqual([records[0]]);
    expect(searchTerminalHistory(records, '/tmp')).toEqual([records[2]]);
    expect(searchTerminalHistory(records, '', 2).map((item) => item.command)).toEqual([
      'npm test',
      'ls src',
    ]);
  });
});
