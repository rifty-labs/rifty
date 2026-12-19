import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { type RequestListener, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { extractNpm } from '../npm-express/oracle.ts';
import { type PtyStep, runUnderPty } from '../tty-inherit-programs.ts';

/** `GET /create-vite` (npm's corgi packument) and its tarball, recorded by `record.ts`. */
export const archive = new URL('./registry.br', import.meta.url);

/** The user's line, typed as is. */
export const LINE = 'npm create vite@latest';

/**
 * npm exec's install prompt (cooked readline), then create-vite's clack prompts: a text,
 * two selects (an arrow, then Enter), a select left on its default, a confirm switched
 * to No. Markers are prompt titles: colour codes never split them.
 */
export const STEPS: readonly PtyStep[] = [
  { after: 'Ok to proceed? (y)', key: 'y\r' },
  { after: 'Project name:', key: 'demo\r' },
  { after: 'Select a framework:', key: '\x1b[B\r' },
  { after: 'Select a variant:', key: '\r' },
  { after: 'Add Vite DevTools?', key: '\r' },
  { after: 'Install with npm and start now?', key: '\x1b[C\r' },
];

/** `node dump.cjs <dir>`: every file under `<dir>`, sorted, with its sha256. */
export const DUMP = `const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
const root = process.argv[2];
const files = walk(root).map((f) => path.relative(root, f)).sort();
console.log(JSON.stringify(files.map((f) =>
  [f, createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex')])));
`;

/** Real Node 24.16.0 + npm 11.21.3 under a PTY against `serve`, typing {@link STEPS}. */
export async function createViteOracle(serve: RequestListener): Promise<{
  readonly status: number | null;
  readonly out: string;
  readonly tree: string;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'npm-create-vite-'));
  const server = createServer(serve);
  try {
    extractNpm(dir);
    const cwd = join(dir, 'work');
    mkdirSync(cwd);
    writeFileSync(join(dir, 'dump.cjs'), DUMP);
    await new Promise<void>((resolve, reject) =>
      server.once('error', reject).listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as { port: number };
    // `npm` on PATH is this npm; sh runs npm exec's `sh -c create-vite`.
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
      npm_config_registry: `http://127.0.0.1:${port}/`,
      npm_config_update_notifier: 'false',
    };
    const run = await runUnderPty(cwd, LINE, env, STEPS, 60_000);
    const dump = await promisify(execFile)(process.execPath, [join(dir, 'dump.cjs'), 'demo'], {
      cwd,
      encoding: 'utf8',
    });
    return { status: run.status, out: run.out, tree: dump.stdout };
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}
