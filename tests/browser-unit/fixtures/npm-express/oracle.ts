import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { type RequestListener, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { shellLine, terminalLine } from '../../../fixtures/terminal-oracle.ts';

export const manifest = '{"name":"app","private":true}\n';
export const archive = new URL('./express.br', import.meta.url);
export const cli = '../package/bin/npm-cli.js';

/** Node 24.16.0's npm 11.21.3 (the image's) at `<dir>/package`. */
export function extractNpm(dir: string) {
  assert.equal(process.version, 'v24.16.0');
  const npm = 'tools/node-parity-runner/fixtures/npm/vendor/npm-11.21.3.tgz';
  assert.equal(
    createHash('sha512').update(readFileSync(npm)).digest('base64'),
    '5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg==',
  );
  execFileSync('tar', ['xzf', npm, '-C', dir], { timeout: 30_000 });
}

// Same distribution, app and isolated HOME for recording and the live oracle.
export async function withRegistry(
  handler: RequestListener,
  run: (
    dir: string,
    origin: string,
    node: (args: string[]) => Promise<{ stdout: string; stderr: string }>,
    /** `node <args>` as a terminal line (terminal-oracle.ts). */
    terminal: (args: string[]) => Promise<{ stdout: string; stderr: string }>,
  ) => Promise<void>,
) {
  const dir = mkdtempSync(join(tmpdir(), 'npm-express-'));
  const server = createServer(handler);
  const mask = process.umask(0o022);
  try {
    extractNpm(dir);
    const cwd = join(dir, 'app');
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'package.json'), manifest);
    await new Promise<void>((resolve, reject) =>
      server.once('error', reject).listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as { port: number };
    const origin = `http://127.0.0.1:${port}`;
    const env = {
      HOME: dir,
      TMPDIR: dir,
      npm_config_globalconfig: join(dir, 'global.npmrc'),
      npm_config_registry: `${origin}/`,
    };
    await run(
      dir,
      origin,
      (args) =>
        promisify(execFile)(process.execPath, args, {
          cwd,
          env,
          timeout: 30_000,
          encoding: 'utf8',
        }),
      async (args) => {
        const line = shellLine([process.execPath, ...args]);
        const { status, ...output } = await terminalLine(line, { cwd, env, timeout: 30_000 });
        assert.equal(status, 0, output.stderr + output.stdout);
        return output;
      },
    );
  } finally {
    process.umask(mask);
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}
