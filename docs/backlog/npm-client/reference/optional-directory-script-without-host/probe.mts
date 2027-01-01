// pnpm exec tsx <this> forms|again|moved|gyp, from the root of a checkout, TMPDIR set. Node level, one local registry: npm 11.21.3,
// `install()` without `scripts` (what the Workbench's own install at open and the no-COI `toolchain.install` call) and
// `npm install` of rifty's terminal.
const R = process.cwd();
const { RegistryClient, install } = await import(`${R}/packages/npm-client/src/index.ts`);
const { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } = await import(
  `${R}/packages/vfs/src/internal/index.ts`
);
const { npmBesideRifty } = await import(`${R}/tests/integration/fixtures/npm-beside-rifty.ts`);
const { TAR_TRAILER, buildHeader, concat, gzip, padToBlock } = await import(
  `${R}/packages/npm-client/src/_test-fixtures/tar-builder.ts`
);

type Files = Record<string, string>;
const GYP = '{"targets":[]}';
const json = (name: string, fields: object) =>
  JSON.stringify({ name, version: '1.0.0', ...fields });
const script = (then = '') => ({ scripts: { postinstall: `echo ran >> "$INIT_CWD/ran"${then}` } });
const encode = (text: string) => new TextEncoder().encode(text);
const archiveOf = (name: string) =>
  gzip(
    concat(
      ...Object.entries({ 'package.json': json(name, {}), 'binding.gyp': GYP }).flatMap(
        ([file, text]) => [
          buildHeader(`package/${file}`, encode(text).length),
          padToBlock(encode(text)),
        ],
      ),
      TAR_TRAILER,
    ),
  );
const one = (fields: object) => ({ '1.0.0': fields });
const beside = await npmBesideRifty(
  {
    plain: one({}),
    d: { '2.0.0': {} },
    post: one(script()),
    carrier: one({ optionalDependencies: { d: 'file:../../d' } }),
    'post-needs-d': one({ ...script(), dependencies: { d: 'file:../../d' } }),
    // The same tarball twice. Metadata as the npm registry serves it for such a package, `npm view ref@1.3.5`:
    g: one({ gypfile: true, scripts: { install: 'node-gyp rebuild' } }),
    // and metadata that says nothing of a script, neither `scripts` nor `gypfile`.
    'g-untold': one({}),
  },
  { 'g@1.0.0': await archiveOf('g'), 'g-untold@1.0.0': await archiveOf('g-untold') },
);
const heard: string[] = [];
console.warn = (...args) => void heard.push(args.join(' '));
const say = (...words: unknown[]) => process.stdout.write(`${words.join(' | ')}\n`);
const short = (text: string) => text.replace(/ \(.*/s, '').slice(0, 90);

async function projectOf(files: Files) {
  const memory = createMemoryFs();
  const vfs = new LinkResolvingVfs(memory.vfs, new LinkResolvingFsSync(memory.fsSync));
  const write = async (all: Files) => {
    for (const [path, text] of Object.entries(all)) {
      await vfs.mkdir(`/project/${path}`.replace(/\/[^/]+$/, ''), { recursive: true });
      await vfs.writeFile(`/project/${path}`, text);
    }
  };
  await write(files);
  const run = async (options: object = {}) => {
    const registry = new RegistryClient({ baseUrl: beside.origin, maxRetries: 0 });
    const lines: string[] = [];
    heard.length = 0;
    const onWarning = (line: string) => void lines.push(line);
    const end = await install({ vfs, cwd: '/project', registry, onWarning, ...options }).then(
      () => 'resolves',
      (error: Error) => `rejects: ${short(error.message)}`,
    );
    return { end, told: JSON.stringify([...lines, ...heard].map(short)) };
  };
  /** Where a place in `node_modules` leads. */
  const at = async (path: string) => {
    const link = await vfs.readlink(`/project/${path}`).catch(() => undefined);
    return link ?? ((await vfs.exists(`/project/${path}`)) ? 'a package' : 'absent');
  };
  return { vfs, write, run, at };
}

async function nobodyRunsScripts(files: Files, name: string) {
  const { vfs, run } = await projectOf(files);
  const { end, told } = await run();
  const has = async (path: string) => ((await vfs.exists(`/project/${path}`)) ? 'there' : 'absent');
  return `${end}, ${name} ${await has(`node_modules/${name}/package.json`)}, plain ${await has('node_modules/plain')}, lock ${await has('package-lock.json')}, told ${told}`;
}
type Seen = Awaited<ReturnType<typeof beside.npm>>;
const seen = ({ code, own, installed }: Seen, name: string) => {
  const there =
    `node_modules/${name}` in installed || `node_modules/${name}/package.json` in installed;
  const runs = (own.ran ?? '').split('\n').filter(Boolean).length;
  return `exit ${code}, ${name} ${there ? 'there' : 'absent'}, script runs ${runs}`;
};

const plain = { plain: '1.0.0' };
const forms = (then: string): Record<string, Files> => {
  const d = { 'd/package.json': json('d', script(then)) };
  return {
    'optional to the project': {
      'package.json': json('app', { dependencies: plain, optionalDependencies: { d: 'file:d' } }),
      ...d,
    },
    'optional to a registry package': {
      'package.json': json('app', { dependencies: { ...plain, carrier: '1.0.0' } }),
      ...d,
    },
    'optional to a workspace member': {
      'package.json': json('app', { dependencies: plain, workspaces: ['w'] }),
      'w/package.json': json('w', { optionalDependencies: { d: 'file:../d' } }),
      ...d,
    },
    'needed by an optional directory': {
      'package.json': json('app', { dependencies: plain, optionalDependencies: { a: 'file:a' } }),
      'a/package.json': json('a', { dependencies: { d: 'file:../d' } }),
      ...d,
    },
    'optional, beside an optional registry package with a script': {
      'package.json': json('app', {
        dependencies: plain,
        optionalDependencies: { post: '1.0.0', d: 'file:d' },
      }),
      ...d,
    },
    'needed by an optional registry package with a script of its own': {
      'package.json': json('app', {
        dependencies: plain,
        optionalDependencies: { 'post-needs-d': '1.0.0' },
      }),
      ...d,
    },
    required: { 'package.json': json('app', { dependencies: { ...plain, d: 'file:d' } }), ...d },
  };
};

try {
  if (process.argv[2] === 'forms')
    for (const [script, then] of [
      ['succeeds', ''],
      ['fails', '; exit 3'],
    ] as const)
      for (const [form, files] of Object.entries(forms(then))) {
        say(`## ${form}; the script ${script}`);
        say('npm', seen(await beside.npm(files, 'npm install'), 'd'));
        say('rifty, terminal', seen(await beside.riftyOn('coi')(files, 'npm install'), 'd'));
        say('rifty, nobody runs scripts', await nobodyRunsScripts(files, 'd'));
      }
  if (process.argv[2] === 'again') {
    const npm = await beside.npmProject();
    await npm.write(forms('')['optional to the project']!);
    for (const time of ['first', 'second', 'third'])
      say(`npm install, the ${time}`, seen(await npm.run('npm install'), 'd'));
  }
  if (process.argv[2] === 'moved') {
    const d = { 'd/package.json': json('d', script()) };
    const carrier = { carrier: '1.0.0' };
    const moves: Record<string, [object, object, string[]]> = {
      'the project asks the registry for another d': [
        { dependencies: carrier },
        { dependencies: { ...carrier, d: '2.0.0' } },
        ['node_modules/d', 'node_modules/carrier/node_modules/d'],
      ],
      'the project gives the directory another name': [
        { optionalDependencies: { d: 'file:d' } },
        { optionalDependencies: { e: 'file:d' } },
        ['node_modules/d', 'node_modules/e'],
      ],
    };
    for (const [move, [before, after, places]] of Object.entries(moves)) {
      say(`## d is there; ${move}`);
      const npm = await beside.npmProject();
      await npm.write({ 'package.json': json('app', before), ...d });
      await npm.run('npm install');
      await npm.write({ 'package.json': json('app', after) });
      const { code, installed } = await npm.run('npm install');
      const inNpm = (path: string) =>
        installed[path]?.replace('-> ', '') ??
        (`${path}/package.json` in installed ? 'a package' : 'absent');
      say('npm', `exit ${code}`, ...places.map((path) => `${path}: ${inNpm(path)}`));
      const project = await projectOf({ 'package.json': json('app', before), ...d });
      await project.run({ ignoreScripts: true });
      await project.write({ 'package.json': json('app', after) });
      const { end, told } = await project.run();
      const now = await Promise.all(places.map(async (at) => `${at}: ${await project.at(at)}`));
      say('rifty, nobody runs scripts', end, ...now, `told ${told}`);
    }
  }
  if (process.argv[2] === 'gyp')
    for (const [kind, name] of [
      ['directory', 'g'],
      ['registry package', 'g'],
      ['registry package, its metadata without a script,', 'g-untold'],
    ] as const)
      for (const field of ['dependencies', 'optionalDependencies']) {
        const own = { 'g/package.json': json('g', {}), 'g/binding.gyp': GYP };
        const isDirectory = kind === 'directory';
        const files: Files = {
          'package.json': json('app', { [field]: { [name]: isDirectory ? 'file:g' : '1.0.0' } }),
          ...(isDirectory && own),
        };
        say(`## ${kind} with a binding.gyp and no scripts, in ${field}`);
        const npm = await beside.npm(files, 'npm install --foreground-scripts');
        const isBuilt = npm.output.includes('node-gyp rebuild');
        say('npm', seen(npm, name), isBuilt ? 'runs node-gyp rebuild' : 'runs nothing');
        heard.length = 0;
        const typed = await beside.riftyOn('coi')(files, 'npm install');
        const isTold = /native addon|left out/.test(`${typed.output}${heard.join('\n')}`);
        say('rifty, terminal', seen(typed, name), isTold ? 'says why' : 'says nothing');
        const { vfs, run } = await projectOf(files);
        const { end, told } = await run();
        const is = async (path: string) =>
          (await vfs.exists(`/project/node_modules/${name}${path}`)) ? 'there' : 'absent';
        say(
          'rifty, nobody runs scripts',
          `${end}, ${name} ${await is('/package.json')}, its build ${await is('/build')}, told ${told}`,
        );
      }
} finally {
  await beside.close();
}
