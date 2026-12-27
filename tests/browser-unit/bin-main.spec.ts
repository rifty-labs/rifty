import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

const pkg = {
  name: 'pair',
  version: '1.0.0',
  bin: { 'pair-c': 'bin/main.cjs', 'pair-m': 'bin/main.mjs', 'pair-w': 'bin/crlf.cjs' },
};
const project = JSON.stringify({
  name: 'app',
  private: true,
  scripts: { pair: 'pair-c && pair-m && pair-w' },
});
const launch = `require('child_process').spawn('sh',['-c','./node_modules/.bin/pair-c && ./node_modules/.bin/pair-m && ./node_modules/.bin/pair-w'],{stdio:['pipe','inherit','inherit']}).on('exit',code=>process.exitCode=code)`;
const head = '#!/usr/bin/env node\n';
const cjs =
  'console.log(JSON.stringify([process.argv[1],require.main===module,module.id,require.main?.filename,__filename]))';
const files = {
  'package.json': JSON.stringify(pkg),
  'bin/main.cjs': head + cjs,
  // npm takes the CR off the `#!` line of a command.
  'bin/crlf.cjs': `#!/usr/bin/env node\r\n${cjs}`,
  'bin/main.mjs': `${head}console.log(JSON.stringify([process.argv[1],import.meta.url,import.meta.main]))`,
};

test('installed CJS and ESM commands have Node main identity through sh, npm run and npx', async ({
  page,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), 'bin-main-'));
  const env = {
    PATH: process.env.PATH,
    HOME: cwd,
    npm_config_offline: 'true',
    npm_config_update_notifier: 'false',
  };
  const run = (file: string, args: string[]) =>
    execFileSync(file, args, { cwd, env, encoding: 'utf8', timeout: 30000 });
  try {
    mkdirSync(join(cwd, 'package/bin'), { recursive: true });
    for (const [path, text] of Object.entries(files))
      writeFileSync(join(cwd, 'package', path), text);
    writeFileSync(join(cwd, 'package.json'), project);
    writeFileSync(join(cwd, 'launch.cjs'), launch);
    const body = execFileSync('tar', ['czf', '-', 'package'], { cwd });
    writeFileSync(join(cwd, 'pair.tgz'), body);
    run('npm', ['install', './pair.tgz', '--no-audit', '--no-fund']);
    const lines = ['node launch.cjs', 'npm run pair', 'npx pair-c', 'npx pair-m', 'npx pair-w'];
    const facts = (out: string, dir: string) =>
      out
        .replaceAll(dir, '<project>')
        .split(/\r?\n/)
        .filter((line) => line.startsWith('['));
    const oracle = lines.map((line) => facts(run('/bin/sh', ['-c', line]), cwd));
    expect(oracle.map((row) => row.length)).toEqual([3, 3, 1, 1, 1]);
    await gotoHarness(page);
    await page.route('**/npm-registry/**', async (route) => {
      const url = route.request().url();
      if (url.endsWith('.tgz'))
        return route.fulfill({ body, contentType: 'application/octet-stream' });
      const dist = {
        tarball: new URL('./pair.tgz', url).href,
        integrity: `sha512-${createHash('sha512').update(body).digest('base64')}`,
      };
      await route.fulfill({
        json: {
          name: pkg.name,
          'dist-tags': { latest: pkg.version },
          versions: { [pkg.version]: { ...pkg, dist } },
        },
      });
    });
    await bootOwner(page, {
      workspaceId: 'bu-bin-main',
      template: 'hidden-empty',
      persistence: 'ephemeral',
    });
    try {
      await writeOwnerFile(page, '/scratch/package.json', project);
      await writeOwnerFile(page, '/scratch/launch.cjs', launch);
      const install = await execLine(page, 'npm install pair@1.0.0');
      expect(install.exit, install.out).toBe(0);
      for (const [i, line] of lines.entries()) {
        const { exit, out } = await execLine(page, line);
        expect(exit, out).toBe(0);
        expect(facts(out, '/home/project'), line).toEqual(oracle[i]);
      }
    } finally {
      await closeOwner(page);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
