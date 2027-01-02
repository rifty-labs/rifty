// From the root of a checkout, TMPDIR set, `<dir>` for the JSON:
//   pnpm exec tsx <this> npm <dir>/npm.json
//   pnpm exec tsx <this> rifty <dir>/main.json
//   pnpm exec tsx <this> summary <dir>/npm.json <dir>/main.json [<dir>/other.json]
// Generated: a registry package `post` with an install script is there, then something changes and installs follow.
// How it is asked for x whether its script ran x what changes x whether the tree's record is trusted. "Nobody runs
// scripts" is `install()` without `scripts`; the terminal is rifty's `npm install`. `other`: the same run over other
// sources (`git apply <prototype>.diff` first).
import { readFileSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';

type Files = Record<string, string>;
interface Manifest {
  dependencies?: Files;
  optionalDependencies?: Files;
  workspaces?: string[];
}
interface State {
  /** `<place>@<version>` below `node_modules`. */
  readonly there: readonly string[];
  /** How often a script of `post` has run. */
  readonly runs: number;
}
type Step = State & { readonly end: string };
interface Run {
  readonly before: State;
  readonly steps: readonly Step[];
}
type Table = Record<string, Record<string, Run>>;

const R = process.cwd();
const [mode, ...paths] = process.argv.slice(2);
const say = (...words: unknown[]) => process.stdout.write(`${words.join(' ')}\n`);
const read = (path: string): Table => JSON.parse(readFileSync(path, 'utf8'));
const isInstalled = ({ end }: Step) => end === 'exit 0';
/** `post` under its name or another, but for the version without a script. */
const hasPost = ({ there }: State) => there.some((at) => /\/(?:post|al)@[12]\./.test(at));

function summary(npm: Table, main: Table, other?: Table) {
  const count = {
    'steps, nobody runs scripts': 0,
    'npm keeps it and runs nothing': 0,
    'npm keeps it and runs nothing; here taken away': 0,
    'of the taken away, its script had run': 0,
    'npm keeps it and runs nothing; here gone since an earlier step': 0,
    'npm keeps it and runs nothing; here the install is refused': 0,
    'of the refused, its script had run': 0,
    'of the refused, beside an optional directory with a script': 0,
    'the same packages as npm': 0,
    'worse than main': 0,
    'steps of the terminal': 0,
    'of them, not as main': 0,
    'of them, as npm: packages, runs of the script, exit code': 0,
  };
  const taken = new Map<string, number>();
  for (const [form, runs] of Object.entries(other ?? main))
    for (const [who, { before, steps }] of Object.entries(runs))
      for (const [index, step] of steps.entries()) {
        const was = main[form]![who]!.steps[index]!;
        const run = npm[form]!.npm!;
        const wanted = run.steps[index]!;
        if (who === 'terminal') {
          count['steps of the terminal']++;
          if (JSON.stringify(was) !== JSON.stringify(step)) count['of them, not as main']++;
          if (JSON.stringify(wanted) === JSON.stringify(step))
            count['of them, as npm: packages, runs of the script, exit code']++;
          continue;
        }
        count['steps, nobody runs scripts']++;
        const earlier = run.steps[index - 1] ?? run.before;
        if (isInstalled(step) === isInstalled(wanted) && `${step.there}` === `${wanted.there}`)
          count['the same packages as npm']++;
        // `npm ci`, the last one, puts all there anew and runs the scripts.
        const isKept =
          isInstalled(wanted) &&
          wanted.runs === earlier.runs &&
          hasPost(wanted) &&
          index < steps.length - 1;
        const hasRun = form.includes('| its script ran |');
        if (isKept) count['npm keeps it and runs nothing']++;
        if (isKept && !isInstalled(step)) {
          count['npm keeps it and runs nothing; here the install is refused']++;
          if (hasRun) count['of the refused, its script had run']++;
          if (form.startsWith('optional, beside an optional directory'))
            count['of the refused, beside an optional directory with a script']++;
        }
        if (isKept && isInstalled(step) && !hasPost(step)) {
          if (hasPost(steps[index - 1] ?? before)) {
            count['npm keeps it and runs nothing; here taken away']++;
            if (hasRun) count['of the taken away, its script had run']++;
            taken.set(who, (taken.get(who) ?? 0) + 1);
          } else count['npm keeps it and runs nothing; here gone since an earlier step']++;
        }
        const isLost = was.there.some((at) => !step.there.includes(at));
        if (isLost || (isInstalled(was) && !isInstalled(step))) count['worse than main']++;
      }
  for (const [what, number] of Object.entries(count)) say(`${what}: ${number}`);
  for (const [who, number] of taken) say(`taken away, ${who}: ${number}`);
}

if (mode === 'summary')
  summary(read(paths[0]!), read(paths[1]!), paths[2] ? read(paths[2]) : undefined);
else await run();

async function run() {
  const load = (path: string) => import(`${R}/packages/${path}`);
  const { RegistryClient, install } = await load('npm-client/src/index.ts');
  const { Shell } = await load('shell/src/index.ts');
  const { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } = await load(
    'vfs/src/internal/index.ts',
  );
  const { createInstallStampAuthority } = await load(
    'workbench/src/glue/install-stamp-authority.ts',
  );
  const { createTestNpmPackageAcquisitionAuthority } = await load(
    'workbench/src/glue/npm-shell-command.test-fixture.ts',
  );
  const { createNpmShellCommand } = await load('workbench/src/glue/npm-shell-command.ts');
  const { runNestedShellCommand } = await load('workbench/src/glue/run-nested-shell-command.ts');
  const { createInstallClaimFs } = await load('workbench/src/workers/install-claim-fs.ts');
  const { npmBesideRifty } = await import(`${R}/tests/integration/fixtures/npm-beside-rifty.ts`);

  const one = (fields: object) => ({ '1.0.0': fields });
  const json = (name: string, fields: object) =>
    JSON.stringify({ name, version: '1.0.0', ...fields });
  const script = (name: string) => ({
    scripts: { postinstall: `echo ${name} >> "$INIT_CWD/ran"` },
  });
  const post = { ...script('post'), bin: { pt: 'index.js' } };
  const beside = await npmBesideRifty({
    plain: one({}),
    plain2: one({}),
    post: { '1.0.0': post, '2.0.0': post, '3.0.0': {} },
    'asks-post': one({ optionalDependencies: { post: '1.0.0' } }),
    'needs-post': one({ dependencies: { post: '1.0.0' } }),
    bundler: one({
      dependencies: { inside: '1.0.0' },
      bundleDependencies: ['inside'],
      bundled: { inside: script('inside') },
    }),
    inside: one(script('inside')),
  });
  const optional = { optionalDependencies: { post: '1.0.0' } };
  const askers: Record<string, [Manifest, Files?]> = {
    optional: [optional],
    required: [{ dependencies: { post: '1.0.0' } }],
    'optional to a package': [{ dependencies: { 'asks-post': '1.0.0' } }],
    'needed by an optional package': [{ optionalDependencies: { 'needs-post': '1.0.0' } }],
    'optional to a workspace member': [
      { workspaces: ['w'] },
      { 'w/package.json': json('w', optional) },
    ],
    'optional, beside an optional directory with a script': [
      { optionalDependencies: { post: '1.0.0', d: 'file:d' } },
      { 'd/package.json': json('d', script('directory')) },
    ],
    'optional, beside a package that bundles one with a script': [
      { ...optional, dependencies: { bundler: '1.0.0' } },
    ],
  };
  const swap = (manifest: Manifest, name: string, range: string) => {
    for (const field of ['dependencies', 'optionalDependencies'] as const) {
      const { post: asked, ...rest } = manifest[field] ?? {};
      if (asked) manifest[field] = { ...rest, [name]: range };
    }
  };
  const add = (manifest: Manifest, name: string, range: string) => {
    manifest.dependencies = { ...manifest.dependencies, [name]: range };
  };
  const changes: Record<string, (manifest: Manifest, isProject: boolean) => void> = {
    nothing: () => {},
    'another dependency is added': (manifest, isProject) => {
      if (isProject) add(manifest, 'plain2', '1.0.0');
    },
    'the lock is deleted': () => {},
    'another version is asked for': (manifest) => swap(manifest, 'post', '2.0.0'),
    'another version takes its place': (manifest, isProject) => {
      if (isProject) add(manifest, 'post', '3.0.0');
    },
    'another name': (manifest) => swap(manifest, 'al', 'npm:post@1.0.0'),
  };
  const firsts = { 'its script ran': 'npm install', 'not run': 'npm install --ignore-scripts' };
  const LOCK = 'package-lock.json';

  const start = (asker: string): Files => {
    const [manifest, more] = askers[asker]!;
    const dependencies = { plain: '1.0.0', ...manifest.dependencies };
    return { 'package.json': json('app', { ...manifest, dependencies }), ...more };
  };
  /** The project's own files after the change. */
  const changed = (change: string, all: Files): Files =>
    Object.fromEntries(
      Object.entries(all).flatMap(([path, text]) => {
        if (path.includes('node_modules/')) return [];
        if (path === LOCK && change === 'the lock is deleted') return [];
        if (path !== 'package.json' && path !== 'w/package.json') return [[path, text]];
        const manifest: Manifest = JSON.parse(text);
        changes[change]!(manifest, path === 'package.json');
        return [[path, JSON.stringify(manifest)]];
      }),
    );
  const without2 = (text: string) => {
    const manifest: Manifest = JSON.parse(text);
    const { plain2: _, ...dependencies } = manifest.dependencies ?? {};
    return { 'package.json': JSON.stringify({ ...manifest, dependencies }) };
  };
  const stateOf = (all: Files): State => ({
    there: Object.keys(all)
      .flatMap((path) => {
        const place = /^(.*node_modules\/[^./][^/]*)\/package\.json$/.exec(path)?.[1];
        return place ? [`${place}@${JSON.parse(all[path]!).version}`] : [];
      })
      .sort(),
    runs: (all.ran ?? '').split('\n').filter((line) => line === 'post').length,
  });
  const commands = ['npm install', 'npm install', 'npm install', 'npm ci'];
  /** Before the third, `plain2` leaves package.json. */
  const LEAVES = 2;

  async function byNpm(asker: string, first: string, change: string) {
    const project = await beside.npmProject();
    await project.write(start(asker));
    const before = await project.run(first);
    const files = { ...before.own, ...before.installed };
    await project.write(changed(change, files));
    if (change === 'the lock is deleted') await project.run(`rm ${LOCK}`);
    const steps: Step[] = [];
    let text = changed(change, files)['package.json']!;
    for (const [index, command] of commands.entries()) {
      if (index === LEAVES) {
        text = without2(text)['package.json'];
        await project.write({ 'package.json': text });
      }
      const { code, own, installed } = await project.run(command);
      steps.push({ end: `exit ${code}`, ...stateOf({ ...own, ...installed }) });
    }
    return { npm: { before: stateOf(files), steps } };
  }

  async function session(stored: Files) {
    const memory = createMemoryFs();
    const fileSystem = new LinkResolvingFsSync(memory.fsSync);
    const vfs = new LinkResolvingVfs(memory.vfs, fileSystem);
    const write = async (files: Files) => {
      for (const [path, text] of Object.entries(files)) {
        await vfs.mkdir(posix.dirname(`/project/${path}`), { recursive: true });
        if (text.startsWith('-> ')) await vfs.symlink(text.slice(3), `/project/${path}`);
        else await vfs.writeFile(`/project/${path}`, text);
      }
    };
    await write(stored);
    const registry = () => new RegistryClient({ baseUrl: beside.origin, maxRetries: 0 });
    interface Place {
      readonly cwd: string;
      readonly env: Files;
    }
    const deps = {
      ...{ vfs, runtimeTier: 'coi', registry: registry() },
      runScript: (_name: string, line: string, at: Place) =>
        runNestedShellCommand(new Shell({ cwd: at.cwd, env: at.env, fileSystem }), line, at),
      packageScripts: {
        run: async (line: string, { cwd, env }: Place) => {
          const shell = new Shell({ cwd, env: { ...env }, fileSystem, shName: 'sh' });
          const { exitCode: code, stdout, stderr } = await shell.run(line);
          return { code, signal: null, stdout, stderr };
        },
        rename: async (from: string, to: string) => fileSystem.renameSync(from, to),
        remove: (path: string) => vfs.rm(path, { recursive: true, force: true }),
        toGuestPath: (path: string) => path,
      },
    };
    const { fs: fsSync, claims: claimIo } = createInstallClaimFs(fileSystem);
    const packageAcquisitionAuthority = createTestNpmPackageAcquisitionAuthority(deps, {
      stamps: createInstallStampAuthority({ vfs, fsSync, claimIo }),
    });
    const shell = new Shell({ cwd: '/project', fileSystem });
    shell.registerCommand('npm', createNpmShellCommand({ ...deps, packageAcquisitionAuthority }));
    const files = async () => {
      const all: Files = {};
      const walk = async (at: string): Promise<void> => {
        for (const { name, isDirectory, isSymbolicLink } of await vfs.readdir(`/project/${at}`)) {
          const path = `${at}${name}`;
          if (isSymbolicLink) all[path] = `-> ${await vfs.readlink(`/project/${path}`)}`;
          else if (isDirectory) await walk(`${path}/`);
          else all[path] = await vfs.readFileText(`/project/${path}`);
        }
      };
      await walk('');
      return all;
    };
    const typed = async (line: string) => {
      const { exitCode } = await shell.run(line);
      await packageAcquisitionAuthority.quiesce();
      return `exit ${exitCode}`;
    };
    const nobody = (options: object): Promise<string> =>
      install({
        ...{ vfs, cwd: '/project', registry: registry(), onWarning: () => {}, ...options },
      }).then(
        () => 'exit 0',
        (error: Error) => `refused: ${error.message.split(' (')[0]}`,
      );
    const removeLock = () => vfs.rm(`/project/${LOCK}`);
    return { write, files, typed, nobody, removeLock };
  }

  async function byRifty(asker: string, first: string, change: string) {
    const runs: Record<string, Run> = {};
    for (const who of [
      'terminal',
      'the same session',
      'another session, the tree known to be whole',
      'another session, the tree not known',
    ]) {
      let project = await session(start(asker));
      await project.typed(first);
      const before = await project.files();
      if (who.startsWith('another')) {
        const modules = Object.entries(before).filter(([path]) => path.includes('node_modules/'));
        project = await session({ ...Object.fromEntries(modules), ...changed(change, before) });
      } else {
        await project.write(changed(change, before));
        if (change === 'the lock is deleted') await project.removeLock();
      }
      const steps: Step[] = [];
      for (const [index, command] of commands.entries()) {
        if (index === LEAVES)
          await project.write(without2((await project.files())['package.json']!));
        const end =
          who === 'terminal'
            ? await project.typed(command)
            : await project.nobody({
                ...(command === 'npm ci' && { frozenLockfile: true }),
                ...(who.endsWith('whole') && index === 0 && { keptTree: true }),
              });
        steps.push({ end, ...stateOf(await project.files()) });
      }
      runs[who] = { before: stateOf(before), steps };
    }
    return runs;
  }

  console.warn = () => {};
  const table: Table = {};
  const forms = Object.keys(askers).flatMap((asker) =>
    Object.entries(firsts).flatMap(([ran, first]) =>
      Object.keys(changes).map((change) => [asker, ran, first, change] as const),
    ),
  );
  for (const [asker, ran, , change] of forms) table[`${asker} | ${ran} | ${change}`] = {};
  const queue = [...forms];
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [asker, ran, first, change] = next;
      table[`${asker} | ${ran} | ${change}`] = await (mode === 'npm' ? byNpm : byRifty)(
        ...([asker, first, change] as const),
      );
    }
  };
  try {
    await Promise.all(Array.from({ length: mode === 'npm' ? 4 : 1 }, work));
  } finally {
    await beside.close();
  }
  writeFileSync(paths[0]!, JSON.stringify(table));
}
