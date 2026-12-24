/**
 * `kill`, `wait`, `jobs`, `$!` and the notices of jobs, as bash 5.3 answers a typed line and dash
 * 0.5.12 `sh -c`: recorded by `fixtures/jobs/capture.ts`. bash 5.2 pads the list and forgets ended
 * jobs otherwise.
 */
import { readFileSync } from 'node:fs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { type Answer, BASH, DASH, ENV, LINES, SESSIONS, same } from '../fixtures/jobs/oracle.ts';
import { Shell } from '../src/index.ts';

const { bash, dash } = JSON.parse(
  readFileSync(new URL('../fixtures/jobs/answers.json', import.meta.url), 'utf8'),
) as Record<'bash' | 'dash', { readonly lines: Readonly<Record<string, Answer>> }> & {
  readonly bash: { readonly sessions: Readonly<Record<string, string>> };
};

async function rifty(line: string, shName?: string): Promise<Answer> {
  const shell = new Shell({ cwd: '/', env: ENV, shName, fileSystem: new MemoryFsSync() });
  try {
    const { exitCode, stdout, stderr } = await shell.run(line);
    return { status: exitCode, stdout: same(stdout), stderr: same(stderr) };
  } finally {
    await shell.dispose();
  }
}

async function riftyTyped(lines: readonly string[]): Promise<string> {
  const shell = new Shell({ cwd: '/', env: ENV, fileSystem: new MemoryFsSync() });
  const terminalInput = { raw: false, setRaw: () => {} };
  let text = '';
  const onChunk = (chunk: string): void => {
    text += chunk;
  };
  for (const line of lines) await shell.run(line, { isTTY: true, terminalInput, onChunk });
  await shell.dispose();
  return same(text);
}

describe('as bash', () => {
  it.concurrent.each([...LINES, ...BASH])('without a terminal: %s', async (line) => {
    expect(await rifty(line)).toEqual(bash.lines[line]);
  });

  it.concurrent.each(SESSIONS.map((lines) => [lines.join('\n'), lines] as const))(
    'typed: %s',
    async (name, lines) => {
      expect(await riftyTyped(lines)).toBe(bash.sessions[name]);
    },
  );
});

it.concurrent.each(DASH)('sh -c, as dash: %s', async (line) => {
  expect(await rifty(line, 'sh')).toEqual(dash.lines[line]);
});
