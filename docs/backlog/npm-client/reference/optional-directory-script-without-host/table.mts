// From the root of a checkout, TMPDIR set, `<dir>` for the JSON:
//   pnpm exec tsx <this> npm <dir>/npm.json
//   pnpm exec tsx <this> rifty <dir>/main.json
//   pnpm exec tsx <this> summary <dir>/npm.json <dir>/main.json
//   pnpm exec tsx <this> compare <dir>/main.json <dir>/other.json      (other: the same run over other sources)
// Generated: where the optional `file:` directory `d` is x its script x what is beside it x what was there before
// x commands in a row. "Nobody runs scripts" is `install()` without `scripts`; the terminal is rifty's `npm install`.
import { readFileSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';

type Files = Record<string, string>;
interface Step {
  readonly end: string;
  readonly there: readonly string[];
  readonly told: readonly string[];
}
type Runs = Record<string, readonly Step[]>;
type Table = Record<string, Runs>;
interface Manifest {
  name: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  workspaces?: string[];
}

const R = process.cwd();
const [mode, ...paths] = process.argv.slice(2);
const isInstalled = ({ end }: Step) => end === 'exit 0';
const say = (...words: unknown[]) => process.stdout.write(`${words.join(' ')}\n`);
const read = (path: string): Table => JSON.parse(readFileSync(path, 'utf8'));

function summary(npm: Table, rifty: Table) {
  const count = { steps: 0, refused: 0, 'of them, npm exit 0': 0, installed: 0 };
  for (const [form, runs] of Object.entries(rifty))
    for (const [index, step] of runs['nobody runs scripts']!.entries()) {
      count.steps++;
      if (isInstalled(step)) count.installed++;
      else {
        count.refused++;
        if (isInstalled(npm[form]!.npm![index]!)) count['of them, npm exit 0']++;
      }
    }
  say('forms', Object.keys(rifty).length, JSON.stringify(count));
  const isScripted = (form: string) => !form.includes('| no script |');
  const passed = Object.entries(rifty).filter(
    ([form, runs]) => isScripted(form) && runs['nobody runs scripts']!.some(isInstalled),
  );
  say('forms where d has a script and an install went through:', passed.length);
}

function compare(main: Table, other: Table) {
  const lost = new Map<string, number>();
  const commands = new Map<number, number>();
  let [steps, same] = [0, 0];
  for (const [form, runs] of Object.entries(other))
    for (const [who, all] of Object.entries(runs))
      for (const [index, step] of all.entries()) {
        const was = main[form]![who]![index]!;
        steps++;
        if (JSON.stringify(was) === JSON.stringify(step)) same++;
        const gone = was.there.filter((path) => !step.there.includes(path));
        if (gone.length === 0) continue;
        commands.set(index + 1, (commands.get(index + 1) ?? 0) + 1);
        const key = `${who}: gone ${gone.join(', ')}; main ${was.end.slice(0, 7)}`;
        lost.set(key, (lost.get(key) ?? 0) + 1);
      }
  say(`steps ${steps}, the same ${same}`);
  for (const [key, number] of lost) say(number, key);
  say('by the command in the row, the fifth is `npm ci`:', JSON.stringify([...commands]));
}

if (mode === 'summary') summary(read(paths[0]!), read(paths[1]!));
else if (mode === 'compare') compare(read(paths[0]!), read(paths[1]!));
else await run();

async function run() {
  const { RegistryClient, install } = await import(`${R}/packages/npm-client/src/index.ts`);
  const { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } = await import(
    `${R}/packages/vfs/src/internal/index.ts`
  );
  const { npmBesideRifty } = await import(`${R}/tests/integration/fixtures/npm-beside-rifty.ts`);
  const one = (fields: object) => ({ '1.0.0': fields });
  const runs = (event: string, then = '') => ({
    scripts: { [event]: `echo ${event} >> "$INIT_CWD/ran"${then}` },
  });
  const json = (name: string, fields: object) =>
    JSON.stringify({ name, version: '1.0.0', ...fields });
  const D = 'file:../../d';
  const beside = await npmBesideRifty({
    plain: one({}),
    plain2: one({}),
    onlyd: one({}),
    post: one(runs('postinstall')),
    carrier: one({ optionalDependencies: { d: D } }),
    'needs-d': one({ dependencies: { d: D } }),
    'has-tool': one({ bin: { tool: 'index.js' } }),
    'tool-needs-d': one({ dependencies: { d: D }, bin: { tool: 'index.js' } }),
  });
  interface Place {
    readonly root: Partial<Manifest>;
    readonly more?: Files;
    readonly d?: object;
  }
  const d = { d: 'file:d' };
  const places: Record<string, Place> = {
    'optional to the project': { root: { optionalDependencies: d } },
    'optional to a registry package': { root: { dependencies: { carrier: '1.0.0' } } },
    'optional to a workspace member': {
      root: { workspaces: ['w'] },
      more: { 'w/package.json': json('w', { optionalDependencies: { d: 'file:../d' } }) },
    },
    'needed by an optional directory': {
      root: { optionalDependencies: { a: 'file:a' } },
      more: { 'a/package.json': json('a', { dependencies: { d: 'file:../d' } }) },
    },
    'needed by an optional registry package': {
      root: { optionalDependencies: { 'needs-d': '1.0.0' } },
    },
    'in dependencies and optionalDependencies': {
      root: { dependencies: d, optionalDependencies: d },
    },
    'two names, both optional': { root: { optionalDependencies: { ...d, e: 'file:d' } } },
    'two names, one required': {
      root: { dependencies: { e: 'file:d' }, optionalDependencies: d },
    },
    'with dependencies of its own': {
      root: { optionalDependencies: d },
      d: { dependencies: { onlyd: '1.0.0', plain: '1.0.0' } },
    },
    'what needs it shares a command': {
      root: {
        dependencies: { 'has-tool': '1.0.0' },
        optionalDependencies: { 'tool-needs-d': '1.0.0' },
      },
    },
    required: { root: { dependencies: d } },
  };
  const scripts: [string, object][] = [
    ['no script', {}],
    ...['preinstall', 'install', 'postinstall', 'prepare'].flatMap((event): [string, object][] => [
      [`${event} succeeds`, runs(event)],
      [`${event} fails`, runs(event, '; exit 3')],
    ]),
  ];
  const besides: Record<string, Partial<Record<'dependencies' | 'optionalDependencies', Files>>> = {
    nothing: {},
    'an optional registry package with a script': { optionalDependencies: { post: '1.0.0' } },
    'a required package that needs it': { dependencies: { 'needs-d': '1.0.0' } },
  };
  const forms: Record<string, Files> = {};
  for (const [place, { root, more, d: own }] of Object.entries(places))
    for (const [script, fields] of scripts)
      for (const [name, add] of Object.entries(besides))
        forms[`${place} | ${script} | ${name}`] = {
          'package.json': json('app', {
            ...root,
            dependencies: { plain: '1.0.0', ...root.dependencies, ...add.dependencies },
            optionalDependencies: { ...root.optionalDependencies, ...add.optionalDependencies },
          }),
          ...more,
          'd/package.json': json('d', { ...fields, ...own }),
        };

  const there = (files: Files) =>
    Object.keys(files)
      .filter((path) => /^node_modules\/(?:\.bin\/)?[^/.][^/]*(?:\/package\.json)?$/.test(path))
      .map((path) => path.replace(/\/package\.json$/, ''))
      .sort();
  const RECORD = 'node_modules/.package-lock.json';
  const commands = ['install', 'install', 'install plain2', 'uninstall plain2', 'ci'];

  async function byNpm(files: Files): Promise<Runs> {
    const project = await beside.npmProject();
    await project.write(files);
    const steps: Step[] = [];
    for (const command of commands) {
      const { code, installed } = await project.run(`npm ${command}`);
      steps.push({ end: `exit ${code}`, there: there(installed), told: [] });
    }
    return { npm: steps };
  }

  /** One file system: the terminal installs `first`, then nobody runs scripts over `files`. */
  async function byRifty(files: Files, first?: Files): Promise<readonly Step[]> {
    let start: Files = files;
    if (first) {
      const terminal = await beside.riftyProject('coi');
      await terminal.write(first);
      const { own, installed, record } = await terminal.run('npm install');
      const text = record ? { [RECORD]: JSON.stringify(record) } : {};
      start = { ...own, ...installed, ...text, ...files };
    }
    const memory = createMemoryFs();
    const vfs = new LinkResolvingVfs(memory.vfs, new LinkResolvingFsSync(memory.fsSync));
    for (const [path, text] of Object.entries(start)) {
      if (path.includes('/.bin/')) continue; // the fixture does not say where it leads
      await vfs.mkdir(posix.dirname(`/project/${path}`), { recursive: true });
      if (text.startsWith('-> ')) await vfs.symlink(text.slice(3), `/project/${path}`);
      else await vfs.writeFile(`/project/${path}`, text);
    }
    const now = async () => {
      const all: Files = {};
      const walk = async (at: string): Promise<void> => {
        for (const entry of await vfs.readdir(`/project/${at}`))
          if (entry.isDirectory && !entry.isSymbolicLink) await walk(`${at}${entry.name}/`);
          else all[`${at}${entry.name}`] = '';
      };
      await walk('');
      return there(all);
    };
    const steps: Step[] = [];
    for (const command of commands) {
      const manifest: Manifest = JSON.parse(await vfs.readFileText('/project/package.json'));
      if (command === 'install plain2') manifest.dependencies!.plain2 = '^1.0.0';
      // biome-ignore lint/performance/noDelete: the key has to go from the file
      if (command === 'uninstall plain2') delete manifest.dependencies!.plain2;
      await vfs.writeFile('/project/package.json', JSON.stringify(manifest));
      const told: string[] = [];
      const end = await install({
        ...{ vfs, cwd: '/project', onWarning: (line: string) => void told.push(line) },
        registry: new RegistryClient({ baseUrl: beside.origin, maxRetries: 0 }),
        // As a session that knows the tree is whole.
        ...(first && steps.length === 0 && { keptTree: true }),
        ...(command === 'ci' && { frozenLockfile: true }),
        ...(command === 'uninstall plain2' && { uninstall: ['plain2'] }),
      }).then(
        () => 'exit 0',
        (error: Error) => `refused: ${error.message.split('\n')[0]}`,
      );
      steps.push({ end, there: await now(), told });
    }
    return steps;
  }

  const edited = (files: Files, edit: (manifest: Manifest) => void): Files =>
    Object.fromEntries(
      Object.entries(files).map(([path, text]) => {
        const manifest: Manifest = JSON.parse(text);
        edit(manifest);
        return [path, JSON.stringify(manifest)];
      }),
    );
  const withoutScript = (files: Files) =>
    edited(files, (manifest) => {
      if (manifest.name === 'd') manifest.scripts = {};
    });
  const asking = new Set(['d', 'e', 'needs-d', 'tool-needs-d', 'carrier']);
  const withoutD = (files: Files) =>
    edited(files, (manifest) => {
      for (const field of ['dependencies', 'optionalDependencies'] as const)
        manifest[field] = Object.fromEntries(
          Object.entries(manifest[field] ?? {}).filter(([name]) => !asking.has(name)),
        );
    });

  console.warn = () => {};
  const table: Table = {};
  const queue = Object.entries(forms);
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [form, files] = next;
      table[form] =
        mode === 'npm'
          ? await byNpm(files)
          : {
              'nobody runs scripts': await byRifty(files),
              'after the terminal': await byRifty(files, files),
              'after the terminal, the script is new': await byRifty(files, withoutScript(files)),
              'after the terminal, d is new': await byRifty(files, withoutD(files)),
            };
    }
  };
  try {
    await Promise.all(Array.from({ length: mode === 'npm' ? 4 : 1 }, work));
  } finally {
    await beside.close();
  }
  writeFileSync(
    paths[0]!,
    JSON.stringify(Object.fromEntries(Object.keys(forms).map((form) => [form, table[form]]))),
  );
}
