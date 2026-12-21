import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { extractNpm } from './npm-express/oracle.ts';
import {
  type PtyStep,
  TTY_INHERIT_FILES,
  TTY_STEP,
  runUnderPty,
  ttyTranscript,
} from './tty-inherit-programs.ts';

/**
 * The path users take: `npm run` → `sh -c` → two node children on the inherited terminal.
 * The first goes raw and exits; the second reads a line, so it sees the reset's cooked mode.
 */
export const NPM_RUN_LINE = 'npm run keys';

export const NPM_RUN_STEPS: readonly PtyStep[] = [
  { after: TTY_STEP, key: 'k' },
  { after: TTY_STEP, key: 'ab\r' },
];

export const NPM_RUN_FILES: Readonly<Record<string, string>> = {
  // Only the program its script runs: the route launchers' nested paths are not its files.
  'child.cjs': TTY_INHERIT_FILES['child.cjs'] as string,
  'package.json': `${JSON.stringify({
    name: 'app',
    version: '1.0.0',
    scripts: { keys: 'node child.cjs exit && node child.cjs cooked' },
  })}\n`,
  // No registry traffic (update check) nor a timing-dependent spinner frame on either side.
  '.npmrc': 'update-notifier=false\nprogress=false\n',
};

/**
 * Node 24.16.0 + npm 11.21.3 under a PTY. Env as the Workbench login's (HOME, PATH; no
 * TERM, no NO_COLOR), so npm's color choice reads the same inputs.
 */
export async function runNpmRunOracle(
  files: Readonly<Record<string, string>> = NPM_RUN_FILES,
  line: string = NPM_RUN_LINE,
  steps: readonly PtyStep[] = NPM_RUN_STEPS,
): Promise<{
  readonly status: number | null;
  readonly out: string;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-tty-npm-run-'));
  try {
    extractNpm(dir);
    const cwd = join(dir, 'work');
    mkdirSync(cwd);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'npm'),
      `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'package/bin/npm-cli.js')}" "$@"\n`,
      { mode: 0o755 },
    );
    const env = {
      HOME: dir,
      TMPDIR: dir,
      PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      npm_config_globalconfig: join(dir, 'global.npmrc'),
    };
    const run = await runUnderPty(cwd, line, env, steps, 60_000);
    return { status: run.status, out: ttyTranscript(run.out) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
