import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { records, turns } from '../src/commands/_records.ts';
import { Shell } from '../src/index.ts';

// Loaded once: otherwise a test's timer fires while the command loads, not while it works.
beforeAll(() =>
  Promise.all([import('../src/commands/sort.ts'), import('../src/commands/uniq.ts')]),
);

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/sort-uniq/linux.json', import.meta.url), 'utf8'),
) as {
  files: Record<string, string>;
  pipelines: [string, string][];
  inputs: Record<string, string>;
  rows: [string, string, string[], string, number, string, string][];
};

for (const [line, stdout] of fixture.pipelines) {
  it(line, async () => {
    const fs = new MemoryFsSync();
    fs.mkdirSync('/p/src/sub', { recursive: true });
    for (const [name, body] of Object.entries(fixture.files))
      fs.writeFileSync(`/p/${name}`, new TextEncoder().encode(body));
    const shell = new Shell({ cwd: '/p', fileSystem: fs });
    expect(await shell.run(line)).toMatchObject({ exitCode: 0, stdout, stderr: '' });
  });
}

// GNU coreutils 9.7. Every byte in a separate read, even inside a character or number.
for (const [cmd, locale, args, input, status, out, stderr] of fixture.rows) {
  it([locale, cmd, ...args, '<', input].join(' '), async () => {
    const fs = new MemoryFsSync();
    fs.mkdirSync('/p', { recursive: true });
    for (const [name, data] of Object.entries(fixture.inputs))
      fs.writeFileSync(`/p/${name}`, Buffer.from(data, 'latin1'));
    const shell = new Shell({ cwd: '/p', fileSystem: fs, env: { LC_ALL: locale } });
    const bytes = Buffer.from(fixture.inputs[input]!, 'latin1');
    let at = 0;
    const stdout: Uint8Array[] = [];
    const words = args.map((arg) => `'${arg.replaceAll("'", "'\\''")}'`);
    const result = await shell.run([cmd, ...words].join(' '), {
      stdin: { read: async () => (at < bytes.length ? bytes.subarray(at, ++at) : null) },
      onOutput: (chunk, stream) => {
        if (stream === 'stdout') stdout.push(chunk);
      },
    });
    expect([result.exitCode, Buffer.concat(stdout).toString('latin1'), result.stderr]).toEqual([
      status,
      out,
      stderr,
    ]);
  });
}

for (const [line, stdout] of [
  ['sort', 'a\nb\nc\n'],
  ['uniq', 'b\na\nc\n'],
  ['uniq -c', '      1 b\n      1 a\n      1 c\n'],
] as const) {
  it(`${line} keeps its lines when a FileHandle reads into one buffer`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sort-uniq-'));
    writeFileSync(join(dir, 'f'), 'b\na\nc\n');
    const file = await open(join(dir, 'f'));
    try {
      const buffer = Buffer.alloc(2);
      const read = async () => {
        const { bytesRead } = await file.read(buffer, 0, 2, null);
        return bytesRead ? buffer.subarray(0, bytesRead) : null;
      };
      const result = await new Shell({ cwd: '/', fileSystem: new MemoryFsSync() }).run(line, {
        stdin: { read },
      });
      expect(result).toMatchObject({ exitCode: 0, stdout, stderr: '' });
    } finally {
      await file.close();
      rmSync(dir, { recursive: true });
    }
  });
}

// `awaitAbortSettlement`: the run ends after the command itself, so all of its output is counted.
for (const [flags, first] of [
  ['sort', 'a\n'],
  ['sort -n', 'a\n'],
  ['sort -u', 'a\n'],
  ['uniq', 'a\n'],
  ['uniq -c', '      1 a\n'],
  ['uniq -u', 'a\n'],
] as const) {
  for (const body of ['a\nb\nc', 'a\nb\n', 'a\nb']) {
    for (const line of [`${flags} f`, `${flags} < f`, `cat f | ${flags}`]) {
      it(`${line} of ${JSON.stringify(body)}: an abort at the first output ends with that record`, async () => {
        const fs = new MemoryFsSync();
        fs.writeFileSync('/f', new TextEncoder().encode(body));
        const stop = new AbortController();
        let out = '';
        const result = await new Shell({ cwd: '/', fileSystem: fs }).run(line, {
          signal: stop.signal,
          awaitAbortSettlement: true,
          onOutput: (chunk) => {
            out += new TextDecoder().decode(chunk);
            stop.abort();
          },
        });
        expect([result.exitCode, result.stderr, out]).toEqual([130, '', first]);
      });
    }
  }
}

for (const line of ['sort missing', 'uniq missing', 'uniq a b c', 'help sort']) {
  it(`${line}: an abort while the command loads leaves nothing to print`, async () => {
    const stop = new AbortController();
    let out = '';
    const run = new Shell({ cwd: '/', fileSystem: new MemoryFsSync() }).run(line, {
      signal: stop.signal,
      awaitAbortSettlement: true,
      onOutput: (chunk) => {
        out += new TextDecoder().decode(chunk);
      },
    });
    stop.abort();
    expect([(await run).exitCode, out]).toEqual([130, '']);
  });
}

for (const line of ['sort', 'uniq']) {
  it(`${line}: a timer's abort arrives in a stdin of ready chunks without a separator`, async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 1);
    let left = 3_000_000;
    const read = async () => (left-- > 0 ? new Uint8Array([97]) : null);
    const result = await new Shell({ cwd: '/', fileSystem: new MemoryFsSync() }).run(line, {
      signal: stop.signal,
      stdin: { read },
    });
    expect([result.exitCode, result.stdout]).toEqual([130, '']);
    expect(left).toBeGreaterThan(0);
  });
}

it('an abort amid a run of one line ends the reading at the next line', async () => {
  const stop = new AbortController();
  const lines = records(new TextEncoder().encode('a\na\n'), '\n', turns(stop.signal));
  expect((await lines.next()).done).toBe(false);
  stop.abort();
  await expect(lines.next()).rejects.toBe(stop.signal.reason);
});

it("uniq -c: a timer's abort arrives in a long run of one line", async () => {
  const fs = new MemoryFsSync();
  fs.writeFileSync('/same', new TextEncoder().encode('a\n'.repeat(1_000_000)));
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 1);
  const run = new Shell({ cwd: '/', fileSystem: fs }).run('uniq -c same', { signal: stop.signal });
  expect(await run).toMatchObject({ exitCode: 130, stdout: '', stderr: '' });
});

// 400 000 lines take far longer than the 50 ms between turns.
const long = new TextEncoder().encode(
  Array.from({ length: 400_000 }, (_, i) => `${(i * 7919) % 400_009}\n`).join(''),
);
const longShell = () => {
  const fs = new MemoryFsSync();
  fs.writeFileSync('/long', long);
  return new Shell({ cwd: '/', fileSystem: fs });
};
for (const line of [
  'sort long',
  'sort -n long',
  'uniq long',
  'uniq -c long',
  'sort < long',
  'uniq < long',
]) {
  it(`${line}: an abort at the first output stops the rest`, async () => {
    const stop = new AbortController();
    let chunks = 0;
    const result = await longShell().run(line, {
      signal: stop.signal,
      awaitAbortSettlement: true,
      onOutput: () => {
        chunks++;
        stop.abort();
      },
    });
    expect(result).toMatchObject({ exitCode: 130, stderr: '' });
    expect(chunks).toBeLessThanOrEqual(3); // one record: count, line, separator
  });

  it(`${line}: a timer's abort arrives before the end`, async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 1);
    let bytes = 0;
    const result = await longShell().run(line, {
      signal: stop.signal,
      awaitAbortSettlement: true,
      onOutput: (chunk) => {
        bytes += chunk.length;
      },
    });
    expect(result).toMatchObject({ exitCode: 130, stderr: '' });
    expect(bytes).toBeLessThan(long.length);
  });
}

it('timeout ends sort and uniq of a long file', async () => {
  for (const cmd of ['sort', 'uniq'])
    expect((await longShell().run(`timeout 0.001 ${cmd} long`)).exitCode).toBe(124);
});

for (const [line, feature] of [
  ['sort -k2', 'sort.-k'],
  ['sort --field-separator=:', 'sort.--field-separator'],
  ['sort -o keep', 'sort.-o'],
  ['sort +1 -2', 'sort.+1'],
  ['sort -V', 'sort.-V'],
  ['sort --sort=human-numeric', 'sort.--sort'],
  ['sort -f', 'sort.-f'],
  ['uniq -i', 'uniq.-i'],
  ['uniq -D', 'uniq.-D'],
  ['uniq --group', 'uniq.--group'],
  ['uniq -1', 'uniq.-1'],
  ['uniq +2', 'uniq.+2'],
  ['uniq - keep', 'uniq.output'],
  ['LC_ALL=de_DE.UTF-8 sort', 'sort.locale'],
  ['POSIXLY_CORRECT=1 uniq', 'uniq.POSIXLY_CORRECT'],
] as const) {
  it(`refuses ${line} by name without touching the output`, async () => {
    const fs = new MemoryFsSync();
    fs.writeFileSync('/keep', new TextEncoder().encode('saved'));
    const result = await new Shell({ cwd: '/', fileSystem: fs }).run(line);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(`Not implemented: shell.${feature}`);
    expect(result.stdout).toBe('');
    expect(new TextDecoder().decode(fs.readFileBytesSync('/keep'))).toBe('saved');
  });
}
