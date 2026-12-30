/**
 * pnpm 12, a native program, by the commands its users type, in the Playground's npm mode: its
 * WebAssembly build of the version the project pins runs (ADR-0614). Real packages, no upstream.
 */
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import semver from '../integration/fixtures/registry/semver-7.8.4.json' with { type: 'json' };
import { closeOwner, execLine } from './fixtures.ts';
import { openWithLock } from './fixtures/locked-registry.ts';

const project = (packageManager: string) =>
  JSON.stringify({
    name: 'app',
    private: true,
    packageManager,
    dependencies: { semver: semver.version },
    scripts: { v: 'semver 1.2.3' },
  });
const FILES = {
  'package.json': '{"name":"around","private":true}',
  // Read from the project's directory too: npm's spinner and notices are no answer of pnpm.
  'pinned/.npmrc': 'progress=false\nupdate-notifier=false\n',
  'pinned/package.json': project('pnpm@12.30.1'),
  'pinned/pnpm-workspace.yaml': 'updateNotifier: false\n',
  'before/package.json': project('pnpm@12.0.0'),
  'eleven/package.json': project('pnpm@11.29.1'),
  // A project of that name: its installer and its files are its own.
  'mine/package.json':
    '{"name":"pnpm","version":"12.30.1","type":"module","scripts":{"preinstall":"node install.js"}}',
  'mine/install.js': "console.log('my installer');",
  'mine/pn': 'my file',
};

test('npx pnpm and npm install -g pnpm run pnpm 12 of the version the project pins', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { asked } = await openWithLock(page, 'tests/registry-locks/bu-pnpm-12', 'pnpm-12', FILES);
  const run = async (line: string) => {
    const { exit, out } = await execLine(page, line);
    expect(exit, `${line}\n${out}`).toBe(0);
    return stripVTControlCharacters(out);
  };
  try {
    expect(await run('(cd pinned && npx -y pnpm --version)')).toMatch(/\n12\.30\.1\n/);
    expect(await run('(cd pinned && npx -y pnpm install)')).toContain('using pnpm v12.30.1');
    await run('npm install -g pnpm');
    expect(await run('(cd pinned && pnpm --version)')).toBe('12.30.1\n');
    expect(await run('(cd pinned && pnpm install --frozen-lockfile)')).toContain(
      'using pnpm v12.30.1',
    );
    expect(await run('(cd pinned && pnpm run v)')).toMatch(/\n1\.2\.3\n$/);
    expect(await run('(mkdir -p pinned/src/deep && cd pinned/src/deep && pnpm run v)')).toMatch(
      /\n1\.2\.3\n$/,
    );
    // One download of the build: every command runs the same one.
    expect(asked.filter((key) => key.endsWith('.tgz') && key.includes('wasm'))).toHaveLength(1);
    for (const line of ['node install.js', 'npm run preinstall'])
      expect(await run(`(cd mine && ${line} && cat pn && ls | cat)`)).toMatch(
        /my installer\nmy fileinstall\.js\npackage\.json\npn\n$/,
      );
    for (const [dir, words] of [
      ['before', 'set "packageManager": "pnpm@12.9.1" in '],
      ['eleven', 'run npx pnpm@11.29.1, or npm install -g pnpm@11.29.1'],
    ]) {
      const { exit, out } = await execLine(page, `(cd ${dir} && pnpm install)`);
      expect(exit).toBe(1);
      expect(out).toContain(words);
    }
  } finally {
    await closeOwner(page);
  }
});
