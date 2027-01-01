/** An optional package with an install script, where nobody runs scripts (`install()` without `scripts`: ensure,
 * `toolchain.install`, an embedder): npm 11.21.3 installs it and runs the script; rifty leaves it out and says so. */
import { RegistryClient, install } from '@riftydev/npm-client';
import { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { type NpmBesideRifty, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';

/** Tells it ran in the project's own directory. */
const ran = (event: string, then = '') => ({
  scripts: { [event]: `echo ${event} >> "$INIT_CWD/ran"${then}` },
});
const one = (fields: object) => ({ '1.0.0': fields });
let beside: NpmBesideRifty;
beforeAll(async () => {
  beside = await npmBesideRifty({
    ...{ pre: one(ran('preinstall')), in: one(ran('install')), post: one(ran('postinstall')) },
    'asks-post': one({ optionalDependencies: { post: '1.0.0' } }),
    linux: one({ os: ['linux'], ...ran('postinstall') }),
    aix: one({ os: ['aix'], ...ran('postinstall') }),
    fails: one(ran('postinstall', '; exit 3')),
  });
});
afterAll(() => beside?.close());

const manifest = (fields: object) => JSON.stringify({ name: 'app', version: '1.0.0', ...fields });
const optional = (name: string) => manifest({ optionalDependencies: { [name]: '1.0.0' } });

async function withoutHost(packageJson: string, ignoreScripts = false) {
  const memory = createMemoryFs();
  const vfs = new LinkResolvingVfs(memory.vfs, new LinkResolvingFsSync(memory.fsSync));
  await vfs.mkdir('/project', { recursive: true });
  await vfs.writeFile('/project/package.json', packageJson);
  const warnings: string[] = [];
  const registry = new RegistryClient({ baseUrl: beside.origin, maxRetries: 0 });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const outcome = await install({
    ...{ vfs, cwd: '/project', registry, ignoreScripts },
    onWarning: (line) => warnings.push(line),
  }).then(
    () => 'resolves',
    (error: Error) => error.message,
  );
  const consoleWarnings = warn.mock.calls.map((args) => args.join(' '));
  warn.mockRestore();
  const files: Record<string, string> = {};
  const walk = async (at: string): Promise<void> => {
    for (const { name, isDirectory, isSymbolicLink } of await vfs.readdir(`/project/${at}`)) {
      if (isDirectory) await walk(`${at}${name}/`);
      else if (!isSymbolicLink)
        files[`${at}${name}`] = await vfs.readFileText(`/project/${at}${name}`);
    }
  };
  await walk('');
  return { outcome, warnings, consoleWarnings, files };
}

const refusal = (name: string, event: string) =>
  `Not implemented: npm-client.lifecycle.${event} (${name}@1.0.0 has an install script ("${event}"); --ignore-scripts installs without running it)`;
const leftOut = (name: string, event: string) =>
  `optional ${name} is left out: ${refusal(name, event)}; npm install in the terminal installs it and runs the script`;

it.each([
  ['preinstall', 'pre', optional('pre')],
  ['install', 'in', optional('in')],
  ['postinstall', 'post', optional('post')],
  ['postinstall, os linux', 'linux', optional('linux')],
  [
    'postinstall, optional to a dependency',
    'post',
    manifest({ dependencies: { 'asks-post': '1.0.0' } }),
  ],
])(
  '%s: npm runs it; left out with a warning, the terminal then installs it',
  async (title, name, packageJson) => {
    const event = title.split(',')[0]!;
    const files = { 'package.json': packageJson };
    const npm = await beside.npm(files, 'npm install');
    expect(npm.code).toBe(0);
    expect(npm.installed).toHaveProperty([`node_modules/${name}/package.json`]);
    expect(npm.own).toHaveProperty(['ran']);

    const ours = await withoutHost(packageJson);
    expect(ours.outcome).toBe('resolves');
    expect(ours.files).not.toHaveProperty([`node_modules/${name}/package.json`]);
    expect(ours.warnings).toEqual([leftOut(name, event)]);
    expect(ours.consoleWarnings).toEqual([]);

    // Where scripts run, `npm install` installs it and runs its script.
    const terminal = await beside.riftyProject('coi');
    await terminal.write(ours.files);
    const again = await terminal.run('npm install');
    expect(again.code).toBe(0);
    expect(again.installed).toHaveProperty([`node_modules/${name}/package.json`]);
    expect(again.own).toHaveProperty(['ran']);
  },
);

it('a required one is refused by name', async () => {
  const ours = await withoutHost(manifest({ dependencies: { post: '1.0.0' } }));
  expect(ours.outcome).toMatch(
    /^Not implemented: npm-client\.lifecycle\.postinstall \(post@1\.0\.0/,
  );
  expect(ours.warnings).toEqual([]);
});

it('one for another os is skipped as npm skips it', async () => {
  const files = { 'package.json': optional('aix') };
  const npm = await beside.npm(files, 'npm install');
  expect(npm.installed).not.toHaveProperty(['node_modules/aix/package.json']);
  const ours = await withoutHost(files['package.json']);
  expect(ours.outcome).toBe('resolves');
  expect(ours.files).not.toHaveProperty(['node_modules/aix/package.json']);
  expect(ours.warnings).toEqual([]);
  expect(ours.consoleWarnings).toEqual([
    'npm: skipped optional dependency aix@1.0.0 (os: ["aix"])',
  ]);
});

it('--ignore-scripts installs it, without a warning', async () => {
  const files = { 'package.json': optional('post') };
  const npm = await beside.npm(files, 'npm install --ignore-scripts');
  expect(npm.installed).toHaveProperty(['node_modules/post/package.json']);
  const ours = await withoutHost(files['package.json'], true);
  expect(ours.outcome).toBe('resolves');
  expect(ours.files).toHaveProperty(['node_modules/post/package.json']);
  expect(ours.warnings).toEqual([]);
  expect(ours.consoleWarnings).toEqual([]);
});

it.each([
  ['runs', 'post'],
  ['fails', 'fails'],
])('where scripts run, a script that %s gets no warning, as with npm', async (_title, name) => {
  const files = { 'package.json': optional(name) };
  const npm = await beside.npm(files, 'npm install 2>&1 >/dev/null');
  expect(npm.output).not.toContain('left out');
  for (const tier of ['coi', 'no-coi'] as const) {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ours = await beside.riftyOn(tier)(files, 'npm install');
    const consoleWarnings = warn.mock.calls.map((args) => args.join(' '));
    warn.mockRestore();
    expect(ours.code).toBe(0);
    expect(ours.own).toHaveProperty(['ran']);
    expect(ours.output).not.toContain('left out');
    expect(consoleWarnings.filter((line) => line.includes(name))).toEqual([]);
    const there = `node_modules/${name}/package.json` in ours.installed;
    expect(there).toBe(`node_modules/${name}/package.json` in npm.installed);
  }
});
