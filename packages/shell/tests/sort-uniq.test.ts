import { readFileSync } from 'node:fs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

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
