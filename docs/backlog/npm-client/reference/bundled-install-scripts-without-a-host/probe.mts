// pnpm exec tsx probe.mts [defect|paths|forms [<words of a title>]]: npm 11.21.3 beside rifty, over one local registry;
// `install()` without `scripts` is an install where nobody runs them. Set TMPDIR first, to a directory outside a
// checkout (docs/process/rules/temp-files.md): npm runs there, with a cache and a home of its own.
import { RegistryClient, install } from '../../../../../packages/npm-client/src/index.ts';
import { planShadowSubstitutionsFromLockfile } from '../../../../../packages/npm-client/src/internal/index.ts';
import {
  LinkResolvingFsSync,
  LinkResolvingVfs,
  MemoryFsSync,
  createMemoryFs,
  setSyncMirror,
} from '../../../../../packages/vfs/src/internal/index.ts';
import { createInstallStampAuthority } from '../../../../../packages/workbench/src/glue/install-stamp-authority.ts';
import { SyncMirrorVfs } from '../../../../../packages/workbench/src/glue/sync-mirror-vfs.ts';
import { installToolchainPackages } from '../../../../../packages/workbench/src/workers/no-coi-toolchain-install.ts';
import { createPackageAcquisitionAuthority } from '../../../../../packages/workbench/src/workers/package-acquisition-authority.ts';
import {
  npmBesideRifty,
  tarballOf,
} from '../../../../../tests/integration/fixtures/npm-beside-rifty.ts';

if (!process.env.TMPDIR) throw new Error('TMPDIR is not set');
const [, , wanted, words = ''] = process.argv;
console.warn = () => {};

type Fields = Record<string, unknown>;
/** Tells it ran in the project's own directory, which a package that goes does not take along. */
const ran = (event: string, then = '') => ({
  scripts: { [event]: `echo ${event} >> "$INIT_CWD/ran"${then}` },
});
const post = ran('postinstall');
const empty = { scripts: { install: '' } };
const late = { scripts: { preinstall: '', ...post.scripts } };
const one = (fields: Fields) => ({ '1.0.0': fields });
/** Bundles `b` and asks for it; the registry's `b` has no script. */
const ownerOfB = (b: Fields) =>
  one({ dependencies: { b: '1.0.0' }, bundleDependencies: ['b'], bundled: { b } });
/** Bundles `a` and asks for it; the registry's `a` has a `postinstall`. */
const owner = (a: Fields, more: Fields = {}) =>
  one({
    ...{ dependencies: { a: '1.0.0' }, bundleDependencies: ['a'], bundled: { a } },
    ...more,
  });
const needsM = { dependencies: { m: '1.0.0' } };
const published = {
  ...{
    own: one(post),
    'own-in': one(ran('install')),
    'own-empty': one(empty),
    'own-late': one(late),
    a: one(post),
  },
  ...{ m: one({}), n: one({}), d: one({}), held: one({}), known: one({}) },
  ...{ o: owner(post), 'o-pre': owner(ran('preinstall')), 'o-in': owner(ran('install')) },
  ...{ 'o-prepare': owner(ran('prepare')), 'o-empty': owner(empty), 'o-late': owner(late) },
  'o-both': owner(post, { bundledDependencies: ['a'] }),
  'o-deep': one({
    ...{ ...needsM, bundleDependencies: ['m'] },
    bundled: { m: { dependencies: { d: '1.0.0' }, bundled: { d: post } } },
  }),
  'o-beside': one({
    ...{ ...needsM, bundleDependencies: ['m', 'n'] },
    bundled: { m: { dependencies: { n: '1.0.0' } }, n: post },
  }),
  'o-unasked': one({ bundleDependencies: ['a'], bundled: { a: post } }),
  'o-unasked-deep': one({ bundleDependencies: ['m'], bundled: { m: { bundled: { d: post } } } }),
  'o-optional': owner(post, { dependencies: {}, optionalDependencies: { a: '1.0.0' } }),
  'o-fails': owner(ran('postinstall', '; exit 3'), {
    ...{ dependencies: {}, optionalDependencies: { a: '1.0.0' } },
  }),
  'o-unasked-alone': one({
    bundleDependencies: ['m'],
    bundled: { m: { bundled: { alone: post } } },
  }),
  ...{
    'o-alone': one({ bundleDependencies: ['a'] }),
    'o-known': one({ bundleDependencies: ['a'] }),
  },
  'asks-own': one({ optionalDependencies: { own: '1.0.0' } }),
  'asks-own-beside': one({
    ...{ ...needsM, optionalDependencies: { own: '1.0.0' } },
    ...{ bundleDependencies: ['m'], bundled: { m: {} } },
  }),
  holding: one({
    ...{ dependencies: { held: '1.0.0' }, bundleDependencies: ['held'] },
    bundled: { held: { optionalDependencies: { rare: '1.0.0' } } },
  }),
  rare: { '1.0.0': { os: ['aix'], ...ran('install') }, '2.0.0': {} },
  'needs-o': one({ dependencies: { o: '1.0.0' } }),
  ...{ b: one({}), p: ownerOfB(post), 'p-empty': ownerOfB(empty) },
  'needs-p': one({ dependencies: { p: '1.0.0' } }),
  'o-named-alone': one({ bundleDependencies: ['alone'], bundled: { alone: post } }),
};
/** The registry has `known`, without scripts, and no `alone`. */
const unnamed = (name: string) =>
  tarballOf({
    ...{ name: `o-${name}`, version: '1.0.0', bundleDependencies: ['a', name] },
    bundled: { a: {}, [name]: post },
  });
const beside = await npmBesideRifty(published, {
  'o-alone@1.0.0': await unnamed('alone'),
  'o-known@1.0.0': await unnamed('known'),
});
const registry = () => new RegistryClient({ baseUrl: beside.origin, maxRetries: 0 });

const needs = (...names: string[]) => ({
  dependencies: Object.fromEntries(names.map((name) => [name, '1.0.0'])),
});
const bundling = (fields: Fields, name: string) => ({ ...fields, bundleDependencies: [name] });
const rare = { dependencies: { holding: '1.0.0', rare: '2.0.0' } };
interface Form {
  readonly fields: Fields;
  /** How many installs make the lock, and how many `fresh` ones follow each other. */
  readonly times?: number;
  readonly npmrc?: string;
}
const forms: Record<string, Form> = {
  'a package of its own, `postinstall`': { fields: needs('own') },
  'a package of its own, `"install": ""`': { fields: needs('own-empty') },
  'a package of its own, `"preinstall": ""` and a `postinstall`': { fields: needs('own-late') },
  'bundled, `postinstall`': { fields: needs('o') },
  'bundled, `preinstall`': { fields: needs('o-pre') },
  'bundled, `install`': { fields: needs('o-in') },
  'bundled, `prepare` alone': { fields: needs('o-prepare') },
  'bundled, `"install": ""`': { fields: needs('o-empty') },
  'bundled, `"preinstall": ""` and a `postinstall`': { fields: needs('o-late') },
  'bundled, the owner has both spellings of the field': { fields: needs('o-both') },
  'bundled in a bundled one': { fields: needs('o-deep') },
  'bundled, beside the bundled one that needs it': { fields: needs('o-beside') },
  'bundled, the owner by an alias': { fields: { dependencies: { z: 'npm:o@1.0.0' } } },
  'bundled, the owner is needed by a dependency': { fields: needs('needs-o') },
  'bundled in each of two owners': { fields: needs('o', 'o-pre') },
  'bundled, the owner in `devDependencies`': { fields: { devDependencies: { o: '1.0.0' } } },
  'bundled, nobody asks for it': { fields: needs('o-unasked') },
  'inside a bundled one, nobody asks for it': { fields: needs('o-unasked-deep') },
  'inside a bundled one, nobody asks for it, not in the registry': {
    fields: needs('o-unasked-alone'),
  },
  'bundled, the owner is optional': { fields: { optionalDependencies: { o: '1.0.0' } } },
  'bundled, optional to its owner': { fields: needs('o-optional') },
  'bundled, optional to its owner, the script fails': { fields: needs('o-fails') },
  'optional, with a tarball of its own': { fields: needs('asks-own') },
  'the same, its asker bundles another': { fields: needs('asks-own-beside') },
  'in the tarball, not named in `bundleDependencies`, not in the registry': {
    fields: needs('o-alone'),
  },
  'the same, the registry has it': { fields: needs('o-known') },
  'not in the tarball, for another `os`, a bundled one asks; 1st lock': { fields: rare },
  'the same, 2nd lock': { fields: rare, times: 2 },
  'the same, 2nd lock, `omit-lockfile-registry-resolved=true`': {
    ...{ fields: rare, times: 2, npmrc: 'omit-lockfile-registry-resolved=true\n' },
  },
  'the project bundles the owner': { fields: bundling(needs('o'), 'o') },
  'the project bundles what needs the owner': { fields: bundling(needs('needs-o'), 'needs-o') },
  'the project bundles the owner, no script in the registry': { fields: bundling(needs('p'), 'p') },
  'the project bundles what needs the owner, no script in the registry': {
    fields: bundling(needs('needs-p'), 'needs-p'),
  },
  'the project bundles a package of its own tarball': { fields: bundling(needs('own'), 'own') },
  'the project bundles the owner, `"install": ""`': {
    fields: bundling(needs('o-empty'), 'o-empty'),
  },
  'the project bundles the owner, `"install": ""`, no script in the registry': {
    fields: bundling(needs('p-empty'), 'p-empty'),
  },
  'the project bundles the owner, not named in it, not in the registry': {
    fields: bundling(needs('o-alone'), 'o-alone'),
  },
  'the project bundles the owner, not named in it, the registry has it': {
    fields: bundling(needs('o-known'), 'o-known'),
  },
  'the project bundles the owner, nobody asks for it': {
    fields: bundling(needs('o-unasked'), 'o-unasked'),
  },
  'the project bundles the owner, nobody asks for it, not in the registry': {
    fields: bundling(needs('o-named-alone'), 'o-named-alone'),
  },
  'the project bundles the owner, inside a bundled one, nobody asks, the registry has it': {
    fields: bundling(needs('o-unasked-deep'), 'o-unasked-deep'),
  },
  'the project bundles the owner, inside a bundled one, nobody asks, not in the registry': {
    fields: bundling(needs('o-unasked-alone'), 'o-unasked-alone'),
  },
  'the project bundles the owner, which is optional': {
    fields: bundling({ optionalDependencies: { o: '1.0.0' } }, 'o'),
  },
  'the project bundles the owner, which is optional, no script in the registry': {
    fields: bundling({ optionalDependencies: { p: '1.0.0' } }, 'p'),
  },
};
const manifest = (fields: Fields) => JSON.stringify({ name: 'app', version: '1.0.0', ...fields });

async function project(files: Record<string, string>) {
  const memory = createMemoryFs();
  const vfs = new LinkResolvingVfs(memory.vfs, new LinkResolvingFsSync(memory.fsSync));
  await vfs.mkdir('/project', { recursive: true });
  for (const [name, text] of Object.entries(files)) await vfs.writeFile(`/project/${name}`, text);
  return vfs;
}
type Vfs = Awaited<ReturnType<typeof project>>;

/** Packages on disk that have an install script with a command. */
async function scripted(vfs: Vfs, dir = '/project/node_modules'): Promise<string[]> {
  if (!(await vfs.exists(dir))) return [];
  const found: string[] = [];
  for (const { name, isDirectory } of await vfs.readdir(dir)) {
    if (isDirectory) found.push(...(await scripted(vfs, `${dir}/${name}`)));
    else if (name === 'package.json') {
      const { scripts = {} } = JSON.parse(await vfs.readFileText(`${dir}/${name}`));
      if (scripts.preinstall || scripts.install || scripts.postinstall) found.push(dir);
    }
  }
  return found;
}

const listed = async (vfs: Vfs) =>
  (await vfs.readdir('/project')).map(({ name }: { name: string }) => name).sort();

function refusal({ message }: Error): string {
  const event = /npm-client\.lifecycle\.(\w+)/.exec(message)?.[1];
  if (!event) return /in sync/.test(message) ? 'lock not in sync' : message;
  return `refused, \`${event}\``;
}

/** One install where nobody runs scripts, in a word. */
async function without(vfs: Vfs, npmRan: boolean, isFrozen = false): Promise<string> {
  try {
    await install({ vfs, cwd: '/project', registry: registry(), frozenLockfile: isFrozen });
  } catch (error) {
    return refusal(error as Error);
  }
  const isThere = (await scripted(vfs)).length > 0;
  return npmRan ? (isThere ? '**silent**' : 'left out') : 'installed';
}

async function row([title, { fields, times = 1, npmrc }]: [string, Form]): Promise<string> {
  const files = { 'package.json': manifest(fields), ...(npmrc && { '.npmrc': npmrc }) };
  const npm = await beside.npmProject();
  await npm.write(files);
  let real = await npm.run('npm install');
  for (let run = 1; run < times; run++) real = await npm.run('npm install');
  if (real.code !== 0) throw new Error(`${title}: npm ${real.code}\n${real.output}`);
  const ours = await beside.riftyOn('coi')(files, 'npm install');
  if (ours.code !== 0) throw new Error(`${title}: rifty ${ours.code}\n${ours.output}`);
  const npmRan = 'ran' in real.own;
  const fresh = await project({ 'package.json': files['package.json'] });
  let first = await without(fresh, npmRan);
  for (let run = 1; run < times; run++) first = await without(fresh, npmRan);
  const locked = { ...files, 'package-lock.json': real.own['package-lock.json']! };
  const cells = [
    ...[npmRan ? 'runs' : 'does not run', 'ran' in ours.own ? 'runs' : 'does not run', first],
    await without(await project(locked), npmRan),
    await without(await project(locked), npmRan, true),
  ];
  return `| ${title} | ${cells.join(' | ')} |`;
}

/** What the record calls the defect: the same script, bundled and not. */
async function defect() {
  for (const name of ['o-in', 'own-in']) {
    const files = { 'package.json': manifest(needs(name)) };
    const real = await beside.npm(files, 'npm install');
    console.log(
      `${name}: npm install: exit ${real.code}, script ${'ran' in real.own ? 'ran' : 'did not run'}`,
    );
    const vfs = await project(files);
    for (const run of ['install() without `scripts`', 'again']) {
      const said = await install({ vfs, cwd: '/project', registry: registry() }).then(
        () => 'resolves',
        ({ message }: Error) => `rejects: ${message}`,
      );
      console.log(`  ${run}: ${said}`);
      const there = (await scripted(vfs)).join(' ') || 'none';
      console.log(`    /project: ${(await listed(vfs)).join(' ')}; its scripts not run: ${there}`);
    }
  }
  const { code, installed } = await beside.npm(
    { 'package.json': manifest(needs('o-fails')) },
    'npm install',
  );
  const there = (path: string) =>
    `node_modules/${path}/package.json` in installed ? 'there' : 'absent';
  console.log(
    `o-fails: npm install: exit ${code}, the owner ${there('o-fails')}, the bundled package ${there('o-fails/node_modules/a')}`,
  );
}

/** The two installs of the Workbench that nobody typed. */
async function paths() {
  for (const name of ['o-in', 'own-in']) {
    const packageJsonText = manifest(needs(name));
    const vfs = await project({ 'package.json': packageJsonText });
    const authority = createPackageAcquisitionAuthority({
      stamps: createInstallStampAuthority({ vfs }),
      adapter: {
        planSnapshotRestore: async () => ({ status: 'rejected', reason: 'none here' }),
        ...{ reset: async () => {}, switchProject: async () => {} },
        install: async () => {
          const result = await install({ vfs, cwd: '/project', registry: registry() });
          const shadowPlan = planShadowSubstitutionsFromLockfile(result.lockfile);
          return { result, packageJsonText, shadowPlan };
        },
      },
    });
    const opened = await authority.dispatch({
      ...{ type: 'activate-and-ensure', packageJsonText, from: () => null },
      register: () => ({ manifestChanged: false }),
      to: { projectId: 'p', root: '/project', slug: 'p' },
    });
    console.log(`${name}: a project opens: ${opened.failure ?? 'no failure told'}`);
    console.log(`  /project: ${(await listed(vfs)).join(' ')}`);
    const fs = new MemoryFsSync();
    fs.mkdirSync('/project', { recursive: true });
    fs.writeFileSync('/project/package.json', new TextEncoder().encode(packageJsonText));
    const mirror = new SyncMirrorVfs();
    setSyncMirror(fs, { async: mirror });
    const said = await installToolchainPackages(
      { cwd: '/project', registryUrl: beside.origin },
      mirror,
    ).then(
      () => 'resolves',
      ({ message }: Error) => `rejects: ${message}`,
    );
    console.log(`${name}: no-COI \`toolchain.install\`: ${said}`);
    console.log(`  /project: ${(await listed(mirror)).join(' ')}`);
  }
}

try {
  if (!wanted || wanted === 'defect') await defect();
  if (!wanted || wanted === 'paths') await paths();
  if (!wanted || wanted === 'forms') {
    console.log(
      "| The package with the script | npm | rifty, scripts run | nobody runs them: no lock | npm's lock | npm's lock, `npm ci` |",
    );
    console.log('|---|---|---|---|---|---|');
    const rows = Object.entries(forms).filter(([title]) => title.includes(words));
    for (let at = 0; at < rows.length; at += 4)
      for (const text of await Promise.all(rows.slice(at, at + 4).map(row))) console.log(text);
  }
} finally {
  await beside.close();
}
