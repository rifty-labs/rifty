/**
 * The context `grep` prints, against GNU grep 3.12 over every short file with lines that are not
 * UTF-8 and with or without a last newline (`fixtures/grep/context.json`, `capture-context.mjs`).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { grep } from '../src/commands/grep.ts';

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/grep/context.json', import.meta.url), 'utf8'),
) as { readonly lines: readonly string[]; readonly rows: ReadonlyArray<readonly [string, string]> };

const files: string[] = [];
for (let texts = [''], n = 0; n < 4; n++) {
  texts = texts.flatMap((text) => fixture.lines.map((line) => `${text}${line}\n`));
  for (const text of texts) files.push(text, text.slice(0, -1));
}

/** The printed marks, and the text of a line only where it is not the file's. */
async function marks(option: string, file: string): Promise<string> {
  const written = { stdout: '', stderr: '' };
  const into = (name: keyof typeof written) => ({
    write: (chunk: string | Uint8Array) => {
      written[name] += Buffer.from(chunk as Uint8Array).toString('latin1');
    },
  });
  const chunks = [new Uint8Array(Buffer.from(file, 'latin1'))];
  const status = await grep([...option.split(' '), 'a'], {
    cwd: '/',
    env: {},
    stdout: into('stdout'),
    stderr: into('stderr'),
    stdin: { read: async () => chunks.shift() ?? null },
  });
  const lines = file.split('\n');
  const short = written.stdout.replace(/(.*)\n/g, (_, line: string) => {
    if (line === '--') return line;
    const [, number, sign, text] = /^(\d)([:-])(.*)$/.exec(line) ?? [];
    const whole = option.includes('o') ? 'a' : lines[Number(number) - 1];
    return number !== undefined && text === whole ? `${number}${sign}` : JSON.stringify(line);
  });
  const binary = 'grep: (standard input): binary file matches\n';
  const said = written.stderr === binary ? '!' : written.stderr;
  return short + said + (status === 0 ? '' : status === 1 ? 'x' : String(status));
}

describe('grep prints the context GNU grep prints', () => {
  for (const [option, recorded] of fixture.rows) {
    it(`${option} over ${files.length} files`, async () => {
      const want = recorded.split(' ');
      expect(want).toHaveLength(files.length);
      const wrong: unknown[] = [];
      for (const [i, file] of files.entries()) {
        const got = await marks(option, file);
        if (got !== want[i]) wrong.push({ file, want: want[i], got });
      }
      expect(wrong).toEqual([]);
    });
  }
});
