import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Argument lines of `drive.cjs`; a page without COI has no threads. */
export const scenarios = (threads: boolean) => [
  'edits',
  'failures',
  'hooked',
  'signals',
  'options',
  threads ? 'graph threads' : 'graph',
];

export const driver = () => readFile(new URL('./drive.cjs', import.meta.url), 'utf8');

/** What Node's own `node --watch` prints for the scenario. */
export async function onNode(scenario: string): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-watch-mode-'));
  try {
    await writeFile(join(cwd, 'drive.cjs'), await driver());
    // The runner's own variables colour the text.
    const env = { PATH: process.env.PATH, HOME: cwd };
    return await new Promise((done, fail) =>
      execFile(
        process.execPath,
        ['drive.cjs', ...scenario.split(' ')],
        { cwd, env, timeout: 115_000 },
        (error, out, err) => (error ? fail(new Error(`${out}${err}`)) : done(out)),
      ),
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
