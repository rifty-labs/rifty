/**
 * `head`, `tail` and `echo` read their words as GNU coreutils 9.7 and bash 5.3 do: every generated
 * argument form against the recorded status, stdout bytes and stderr
 * (`fixtures/head-tail-echo/linux.json`, `capture.mjs`).
 */
import { readFileSync } from 'node:fs';
import { NotImplementedError } from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { echo } from '../src/commands/echo.ts';
import { head } from '../src/commands/head.ts';
import { tail } from '../src/commands/tail.ts';
import { Shell } from '../src/index.ts';
import type { CommandContext } from '../src/types.ts';

type Row = readonly ['head' | 'tail' | 'echo', readonly string[], number, string, string];
const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/head-tail-echo/linux.json', import.meta.url), 'utf8'),
) as { readonly files: Readonly<Record<string, string>>; readonly rows: readonly Row[] };

const COMMANDS = { head, tail, echo };
const latin1 = (text: string) => new Uint8Array(Buffer.from(text, 'latin1'));

function tree(): MemoryFsSync {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/t/dir', { recursive: true });
  for (const [name, body] of Object.entries(fixture.files)) {
    fs.writeFileSync(`/t/${name}`, latin1(body));
  }
  return fs;
}

async function run(command: keyof typeof COMMANDS, args: readonly string[]) {
  const written = { stdout: '', stderr: '' };
  const into = (name: keyof typeof written) => ({
    write: (chunk: string | Uint8Array) => {
      written[name] += Buffer.from(chunk as Uint8Array).toString('latin1');
    },
  });
  const chunks = [latin1(fixture.files.f!)];
  const ctx: CommandContext = {
    cwd: '/t',
    env: {},
    fileSystem: tree(),
    stdout: into('stdout'),
    stderr: into('stderr'),
    stdin: { read: async () => chunks.shift() ?? null },
  };
  const outcome = await COMMANDS[command]([...args], ctx).catch((error: unknown) => error);
  return { outcome, ...written };
}

/** As capture.mjs: a long output by its two ends and length. */
const short = (text: string) =>
  text.length <= 120 ? text : `${text.slice(0, 20)}…${text.length}…${text.slice(-20)}`;

describe('head, tail, echo against the recorded GNU rows', () => {
  for (const [command, args, status, stdout, stderr] of fixture.rows) {
    it(JSON.stringify([command, ...args]), async () => {
      const got = await run(command, args);
      expect({ ...got, stdout: short(got.stdout) }).toEqual({ outcome: status, stdout, stderr });
    });
  }
});

describe('what head and tail leave out is refused by name before any output', () => {
  const REFUSED: ReadonlyArray<readonly ['head' | 'tail', readonly string[], string]> = [
    ['head', ['-z', 'f'], 'shell.head.-z'],
    ['head', ['-5z', 'f'], 'shell.head.-z'],
    ['head', ['--zero-terminated', 'f'], 'shell.head.-z'],
    ['head', ['--help'], 'shell.head.--help'],
    ['head', ['--version'], 'shell.head.--version'],
    ['tail', ['-f', 'f'], 'shell.tail.-f'],
    ['tail', ['-20f', 'f'], 'shell.tail.-f'],
    ['tail', ['+5f', 'f'], 'shell.tail.-f'],
    ['tail', ['-5cf', 'f'], 'shell.tail.-f'],
    ['tail', ['-fn', '5', 'f'], 'shell.tail.-f'],
    ['tail', ['f', '--follow', '-n5'], 'shell.tail.-f'],
    ['tail', ['--follow=name', 'f'], 'shell.tail.-f'],
    ['tail', ['-F', 'f'], 'shell.tail.-F'],
    ['tail', ['--retry', 'f'], 'shell.tail.--retry'],
    ['tail', ['--pid=1', 'f'], 'shell.tail.--pid'],
    ['tail', ['-s', '1', 'f'], 'shell.tail.-s'],
    ['tail', ['-z', 'f'], 'shell.tail.-z'],
    ['tail', ['--help'], 'shell.tail.--help'],
  ];
  for (const [command, args, feature] of REFUSED) {
    it(JSON.stringify([command, ...args]), async () => {
      const { outcome, stdout, stderr } = await run(command, args);
      expect(outcome).toBeInstanceOf(NotImplementedError);
      expect(outcome).toMatchObject({ feature });
      expect(stdout + stderr).toBe('');
    });
  }
});

describe('typed lines', () => {
  const LINES: ReadonlyArray<readonly [string, string]> = [
    ['cat f | head -3', '1\n2\n3\n'],
    ['cat f | tail -2', '14\n15\n'],
    ['head -8 f | tail -3', '6\n7\n8\n'],
    ['tail +14 f', '14\n15\n'],
    ['head -1 f; echo "---"; tail -1 f', '1\n---\n15\n'],
    ['echo "- item" --- -x', '- item --- -x\n'],
  ];
  for (const [line, stdout] of LINES) {
    it(line, async () => {
      const result = await new Shell({ cwd: '/t', fileSystem: tree() }).run(line);
      expect(result).toMatchObject({ exitCode: 0, stdout, stderr: '' });
    });
  }
});
