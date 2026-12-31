/**
 * Fault: the user's cancel lands while the second install puts a package below `file:libs/a` anew,
 * after it took away part or all of what was there and before the new files are written. The next
 * install leaves what npm 11.21.3's second install leaves. And a cancel that lands once a file of the
 * user's at a command of the directory went aside puts it back.
 */
import { dirname } from 'node:path';
import { type InstallScriptHost, RegistryClient, install } from '@riftydev/npm-client';
import { Shell } from '@riftydev/shell';
import { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type NpmBesideRifty, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';
import { packagesOf } from './fixtures/npm-tree-state.ts';

let beside: NpmBesideRifty;
beforeAll(async () => {
  beside = await npmBesideRifty({
    absent: { '1.0.0': { bin: { leaf: 'missing.js' } }, '1.1.0': {} },
    built: {
      '1.0.0': { bin: { leaf: 'missing.js' }, scripts: { postinstall: 'echo built >> index.js' } },
      '1.1.0': {},
    },
  });
});
afterAll(() => beside?.close());

const project = (leaf: string) => ({
  'package.json': JSON.stringify({
    name: 'app',
    version: '1.0.0',
    dependencies: { [leaf]: '1.1.0', a: 'file:libs/a' },
  }),
  'libs/a/package.json': JSON.stringify({
    name: 'a',
    version: '1.0.0',
    dependencies: { [leaf]: '1.0.0' },
  }),
});

/** Below `/w`: path → text or `-> target`, but npm's record. */
async function diskOf(vfs: LinkResolvingVfs, dir = ''): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const { name, isDirectory, isSymbolicLink } of await vfs.readdir(`/w/${dir}`)) {
    const at = `${dir}${name}`;
    if (at === 'node_modules/.package-lock.json') continue;
    if (isSymbolicLink) found[at] = `-> ${await vfs.readlink(`/w/${at}`)}`;
    else if (isDirectory) Object.assign(found, await diskOf(vfs, `${at}/`));
    else found[at] = await vfs.readFileText(`/w/${at}`);
  }
  return found;
}

it.each(
  (['coi', 'no-coi'] as const).flatMap((tier) =>
    ['absent', 'built'].flatMap((leaf) => [1, 2].map((taken) => [tier, leaf, taken] as const)),
  ),
)('%s, %s: cancelled after %i of its entries went', async (tier, leaf, taken) => {
  const npm = await beside.npmProject();
  await npm.write(project(leaf));
  for (const run of [1, 2]) expect((await npm.run('npm install')).code, `npm ${run}`).toBe(0);
  const theirs = await npm.run('true');

  const memory = createMemoryFs();
  const fileSystem = new LinkResolvingFsSync(memory.fsSync);
  const vfs = new LinkResolvingVfs(memory.vfs, fileSystem);
  for (const [path, text] of Object.entries(project(leaf))) {
    await vfs.mkdir(dirname(`/w/${path}`), { recursive: true });
    await vfs.writeFile(`/w/${path}`, text);
  }
  const below = `/w/libs/a/node_modules/${leaf}/`;
  let cancel: { readonly controller: AbortController; left: number } | undefined;
  /** The cancel comes once `taken` entries of the package are gone, by removal or moved aside. */
  const went = (path: string) => {
    if (cancel && path.startsWith(below) && --cancel.left === 0) cancel.controller.abort();
  };
  const scripts: InstallScriptHost = {
    async run({ command, path, env }) {
      const shell = new Shell({ cwd: path, env: { ...env }, fileSystem, shName: 'sh' });
      const { exitCode: code, stdout, stderr } = await shell.run(command);
      return { code, signal: null, stdout, stderr };
    },
    async rename(from, to) {
      fileSystem.renameSync(from, to);
      went(from);
    },
    async remove(path) {
      await vfs.rm(path, { recursive: true, force: true });
      went(path);
    },
  };
  const npmInstall = (signal?: AbortSignal) =>
    install({
      ...{ vfs, cwd: '/w', runtimeTier: tier, scripts, onSubstitution: () => {} },
      registry: new RegistryClient({ baseUrl: beside.origin, maxRetries: 0 }),
      ...(signal && { signal }),
    });
  await npmInstall();
  cancel = { controller: new AbortController(), left: taken };
  await expect(npmInstall(cancel.controller.signal)).rejects.toThrow(/abort/i);
  expect(cancel.left, 'the cancel landed').toBeLessThanOrEqual(0);
  cancel = undefined;
  await npmInstall();
  const ours = await diskOf(vfs);
  const want = { ...theirs.own, ...theirs.installed };
  // Of a launcher in the top `node_modules/.bin` the outcome keeps only that it is there.
  for (const path of Object.keys(ours)) if (path.startsWith('node_modules/.bin/')) ours[path] = '';
  expect(ours).toEqual(want);
  const record = JSON.parse(await vfs.readFileText('/w/node_modules/.package-lock.json'));
  expect(packagesOf(record)).toEqual(packagesOf(theirs.record));
});

it.each(['coi', 'no-coi'] as const)("%s: the user's file at a command is back", async (tier) => {
  const memory = createMemoryFs();
  const fileSystem = new LinkResolvingFsSync(memory.fsSync);
  const vfs = new LinkResolvingVfs(memory.vfs, fileSystem);
  const files = {
    ...project('absent'),
    'libs/a/package.json': JSON.stringify({
      ...{ name: 'a', version: '1.0.0', bin: { a: 'cli.js' } },
      scripts: { prepare: 'echo ready > ready' },
    }),
    'libs/a/cli.js': '#!/usr/bin/env node\n',
    'node_modules/.bin/a': 'mine',
  };
  for (const [path, text] of Object.entries(files)) {
    await vfs.mkdir(dirname(`/w/${path}`), { recursive: true });
    await vfs.writeFile(`/w/${path}`, text);
  }
  const controller = new AbortController();
  const launcher = '/w/node_modules/.bin/a';
  const scripts: InstallScriptHost = {
    async run({ command, path, env }) {
      const shell = new Shell({ cwd: path, env: { ...env }, fileSystem, shName: 'sh' });
      const { exitCode: code, stdout, stderr } = await shell.run(command);
      return { code, signal: null, stdout, stderr };
    },
    async rename(from, to) {
      fileSystem.renameSync(from, to);
      if (from === launcher) controller.abort();
    },
    remove: (path) => vfs.rm(path, { recursive: true, force: true }),
  };
  const failed = install({
    ...{ vfs, cwd: '/w', runtimeTier: tier, scripts, onSubstitution: () => {} },
    registry: new RegistryClient({ baseUrl: beside.origin, maxRetries: 0 }),
    signal: controller.signal,
  });
  await expect(failed).rejects.toThrow(/abort/i);
  expect(controller.signal.aborted, 'the cancel landed').toBe(true);
  expect(await vfs.readFileText(launcher)).toBe('mine');
  expect((await vfs.readdir(dirname(launcher))).map(({ name }) => name)).toEqual(['a']);
});

it.each(['chmod', 'rm'] as const)(
  "no script to run, cancelled in the `%s` of a command: the user's file or the link is there",
  async (operation) => {
    const memory = createMemoryFs();
    const fileSystem = new LinkResolvingFsSync(memory.fsSync);
    const vfs = new LinkResolvingVfs(memory.vfs, fileSystem);
    const files = {
      ...project('absent'),
      'libs/a/package.json': JSON.stringify({ name: 'a', version: '1.0.0', bin: { a: 'cli.js' } }),
      'libs/a/cli.js': '#!/usr/bin/env node\n',
      'node_modules/.bin/a': 'mine',
    };
    for (const [path, text] of Object.entries(files)) {
      await vfs.mkdir(dirname(`/w/${path}`), { recursive: true });
      await vfs.writeFile(`/w/${path}`, text);
    }
    const launcher = '/w/node_modules/.bin/a';
    const at = operation === 'rm' ? launcher : '/w/node_modules/a/cli.js';
    const controller = new AbortController();
    const cancelAfter =
      <A extends [string, ...unknown[]]>(run: (...args: A) => Promise<void>) =>
      async (...args: A) => {
        await run(...args);
        if (args[0] === at) controller.abort();
      };
    vfs.chmod = cancelAfter(vfs.chmod.bind(vfs));
    vfs.rm = cancelAfter(vfs.rm.bind(vfs));
    const failed = install({
      ...{ vfs, cwd: '/w', runtimeTier: 'coi', onSubstitution: () => {} },
      registry: new RegistryClient({ baseUrl: beside.origin, maxRetries: 0 }),
      signal: controller.signal,
    });
    await expect(failed).rejects.toThrow(/abort/i);
    expect(controller.signal.aborted, 'the cancel landed').toBe(true);
    if (operation === 'rm') expect(await vfs.readlink(launcher)).toBe('../a/cli.js');
    else expect(await vfs.readFileText(launcher)).toBe('mine');
  },
);
