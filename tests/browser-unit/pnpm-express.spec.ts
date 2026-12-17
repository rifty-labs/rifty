import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { manifest } from './fixtures/npm-express/oracle.ts';
import { serve, setup } from './fixtures/npm-express/scenario.ts';
import { inWorkbench } from './fixtures/npm-express/workbench.ts';
import { replay } from './fixtures/pnpm-express/registry.ts';

const inspect = readFileSync(
  new URL('./fixtures/pnpm-express/inspect.cjs', import.meta.url),
  'utf8',
);
const root = resolve('tests/node_modules/pnpm');
type Run = (args: string[]) => Promise<{ stdout: string; stderr: string }>;

async function sequence(node: Run, cli: string, hits: string[]) {
  const version = await node([cli, '--version']);
  expect(version.stdout).toBe('11.5.2\n');
  async function install(...args: string[]) {
    const result = await node([cli, 'install', ...args]);
    expect(result.stderr).toBe('');
    const { stdout } = await node(['../inspect.cjs']);
    const { linked, index, ...project } = JSON.parse(stdout);
    return { project, linked, index, requests: hits.splice(0).sort() };
  }
  const cold = await install('express');
  const repeat = await install('express');
  await node(['../inspect.cjs', 'remove']);
  const frozen = await install('--frozen-lockfile');
  const answer = await node(['serve.cjs']);
  return { cold, repeat, frozen, answer: answer.stdout };
}

test('original pnpm installs Express, repeats, restores frozen and serves in Workbench', async ({
  page,
}) => {
  test.setTimeout(600_000);
  expect(process.version).toBe('v24.16.0');
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-express-'));
  const mask = process.umask(0o022);
  const registry = await replay(dir);
  try {
    const cwd = join(dir, 'app');
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'package.json'), manifest);
    writeFileSync(join(cwd, 'serve.cjs'), serve);
    writeFileSync(join(dir, 'inspect.cjs'), inspect);
    // execFile rejects non-zero exits; inWorkbench checks both the shell and guest exits.
    const expected = await sequence(
      (args) =>
        promisify(execFile)(process.execPath, args, { cwd, env: registry.env, timeout: 60_000 }),
      join(root, 'bin/pnpm.mjs'),
      registry.hits,
    );
    expect(expected.answer).toBe('200 hello express\n');
    expect(expected.cold.requests).toEqual([...registry.entries.keys()].sort());
    const tarballs = expected.cold.requests.filter((key) => key.endsWith('.tgz'));
    expect(tarballs).toHaveLength(65);
    const input = await setup(page, root, inspect);
    const actual = await inWorkbench(
      page,
      { ...input, registryUrl: registry.registryUrl },
      (node) => sequence((args) => node(args.join(' ')), '/tmp/npm/bin/pnpm.mjs', registry.hits),
    );
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    expect(actual.answer).toBe(expected.answer);
    for (const phase of ['cold', 'repeat', 'frozen'] as const) {
      expect(actual[phase].project, phase).toEqual(expected[phase].project);
      // Known differences in store identity and index visibility (package-tooling.md).
      expect(expected[phase]).toMatchObject({
        linked: 563,
        index: true,
        project: { contentFiles: 526 },
      });
      expect(actual[phase]).toMatchObject({ linked: 0, index: false });
      if (phase === 'cold') expect(actual[phase].requests).toEqual(expected[phase].requests);
      else {
        expect(expected[phase].requests).toEqual([]);
        expect(actual[phase].requests).toEqual(tarballs);
      }
    }
  } finally {
    process.umask(mask);
    registry.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
