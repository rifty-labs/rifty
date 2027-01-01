// pnpm exec tsx <this>, from the root of a checkout, TMPDIR set. The shapes in which the three heads of PR #2325 were worse than
// `main`: what the next try must keep. npm 11.21.3 beside rifty. The third is asked of `install()`: a link of the user's has to
// stand in the place of a package, and the npm command's fixture makes none. How npm ends in its last row (exit 1 or 0, with
// `only-1.1.0.js` or not) differs from run to run; no row of rifty's does.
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
const json = JSON.stringify;
const named = (name: string, version: string, fields: object = {}) =>
  json({ name, version, ...fields });
const tarball = (files: Files): Promise<Uint8Array> =>
  gzip(
    concat(
      ...Object.entries(files).flatMap(([path, text]) => {
        const body = new TextEncoder().encode(text);
        return [buildHeader(`package/${path}`, body.length), padToBlock(body)];
      }),
      TAR_TRAILER,
    ),
  );

const copy = {
  'node_modules/leaf/package.json': named('leaf', '1.0.0'),
  'node_modules/leaf/index.js': 'of the tarball around it',
};
const quiet = { dependencies: { leaf: '^1.0.0' } };
const part = { dependencies: { inner: '1.0.0', leaf: '1.0.0' }, bundleDependencies: ['inner'] };
const outer = {
  dependencies: { other: '1.0.0', quiet: '1.0.0', leaf: '2.0.0' },
  bundleDependencies: ['other'],
};
const beside = await npmBesideRifty(
  {
    inner: { '1.0.0': {} },
    other: { '1.0.0': {} },
    leaf: { '1.0.0': {}, '1.1.0': {}, '2.0.0': {}, '3.0.0': {} },
    quiet: { '1.0.0': quiet, '2.0.0': {} },
    part: { '1.0.0': part },
    outer: { '1.0.0': outer },
  },
  {
    'leaf@1.1.0': await tarball({
      'package.json': named('leaf', '1.1.0'),
      'index.js': 'of the registry',
      'only-1.1.0.js': '',
    }),
    'quiet@1.0.0': await tarball({ 'package.json': named('quiet', '1.0.0', quiet), ...copy }),
    'part@1.0.0': await tarball({
      'package.json': named('part', '1.0.0', part),
      'node_modules/inner/package.json': named('inner', '1.0.0'),
      ...copy,
    }),
    'outer@1.0.0': await tarball({
      'package.json': named('outer', '1.0.0', outer),
      'node_modules/other/package.json': named('other', '1.0.0'),
    }),
  },
);
const below = (files: Files, at: string) => {
  const found = Object.keys(files).filter((path) => `${path}/`.startsWith(`${at}/`));
  const shown = found.map((path) => {
    if (path === at) return files[path]!.startsWith('-> ') ? 'the link' : 'a file';
    const version = path.endsWith('/package.json') ? ` ${JSON.parse(files[path]!).version}` : '';
    return `${path.slice(at.length + 1)}${version}`;
  });
  return shown.sort().join(' + ') || 'NOTHING';
};
const WHO = ['npm', 'coi', 'no-coi'] as const;
const open = (who: (typeof WHO)[number]) =>
  who === 'npm' ? beside.npmProject() : beside.riftyProject(who);

// 1. dbda8060ff wrote the new version over the old one's files.
for (const who of WHO) {
  const project = await open(who);
  const wants = (leaf: string) => ({
    'package.json': named('app', '1.0.0', {
      dependencies: { quiet: '1.0.0', leaf: '2.0.0' },
      overrides: { quiet: { leaf } },
    }),
  });
  await project.write(wants('1.1.0'));
  await project.run('npm install');
  await project.write(wants('1.0.0'));
  const { code, installed } = await project.run('npm install');
  console.log(
    `1, a package placed over a copy in a tarball goes from 1.1.0 to 1.0.0 | ${who} | exit ${code}, ${below(installed, 'node_modules/quiet/node_modules/leaf')}`,
  );
}

// 2. eaf1ae9125 took it away with the second install.
for (const who of WHO) {
  const project = await open(who);
  await project.write({
    'package.json': named('app', '1.0.0', { dependencies: { part: '1.0.0', leaf: '2.0.0' } }),
  });
  await project.run('npm install');
  const { code, installed, own } = await project.run('npm install');
  const at = 'node_modules/part/node_modules/leaf';
  const entry = JSON.parse(own['package-lock.json']!).packages[at];
  console.log(
    `2, needed, in the tarball, not named in bundleDependencies, nothing changed | ${who} | exit ${code}, ${below(installed, at)}, inBundle in the lock: ${entry?.inBundle ?? false}`,
  );
}

// 3. 846d9e2413 wrote through the link, failed on the file, left the file more.
const AT = 'node_modules/outer/node_modules/quiet/node_modules/leaf';
const MINE = 'the source of the user';
const app: Files = {
  'package.json': named('app', '1.0.0', {
    dependencies: { outer: '1.0.0', quiet: '2.0.0', leaf: '3.0.0' },
    bundleDependencies: ['outer'],
    overrides: { quiet: { leaf: '1.1.0' } },
  }),
  'mine/package.json': named('leaf', '1.1.0'),
  'mine/index.js': MINE,
};
const TEXT = '../../../../../mine';
const WHAT = ['a link to mine/', 'a link to nothing', 'a file', 'edited, a file more'] as const;
const links = { 'a link to mine/': TEXT, 'a link to nothing': '../nothing' } as const;
const extra = { [`${AT}/package.json`]: named('leaf', '9.9.9'), [`${AT}/more.txt`]: '' };
const say = (what: string, who: string, end: string, files: Files) =>
  console.log(
    `3, placed on its own over a copy in a tarball, inBundle in the lock since the project bundles a package above; in its place: ${what} | ${who} | ${end}, ${below(files, AT)}, mine/index.js ${files['mine/index.js'] === MINE ? 'whole' : 'OVERWRITTEN'}`,
  );
for (const what of WHAT) {
  const npm = await beside.npmProject();
  await npm.write(app);
  await npm.run('npm install');
  if (what !== 'edited, a file more') await npm.run(`rm -r ${AT}`);
  if (what in links) await npm.run(`ln -s ${links[what as keyof typeof links]} ${AT}`);
  else await npm.write(what === 'a file' ? { [AT]: '' } : extra);
  const outcome = await npm.run('npm install');
  say(what, 'npm', `exit ${outcome.code}`, { ...outcome.own, ...outcome.installed });

  const memory = createMemoryFs();
  const vfs = new LinkResolvingVfs(memory.vfs, new LinkResolvingFsSync(memory.fsSync));
  const write = async (files: Files) => {
    for (const [path, text] of Object.entries(files)) {
      await vfs.mkdir(`/project/${path}`.replace(/\/[^/]+$/, ''), { recursive: true });
      await vfs.writeFile(`/project/${path}`, text);
    }
  };
  const registry = new RegistryClient({ baseUrl: beside.origin, maxRetries: 0 });
  const remove = (path: string) => vfs.rm(path, { recursive: true, force: true });
  // With someone to run scripts an install leaves its record of the tree, and the next one trusts it. None is run here.
  const scripts = {
    run: () => Promise.reject(new Error('no script here')),
    rename: () => Promise.reject(new Error('no script here')),
    remove,
  };
  const run = () =>
    install({ vfs, cwd: '/project', registry, scripts }).then(
      () => 'resolves',
      (error: Error) => `rejects: ${error.message}`,
    );
  await write(app);
  const first = await run();
  if (first !== 'resolves') throw new Error(first);
  if (what !== 'edited, a file more') await remove(`/project/${AT}`);
  if (what in links) await vfs.symlink(links[what as keyof typeof links], `/project/${AT}`);
  else await write(what === 'a file' ? { [AT]: '' } : extra);
  const end = await run();
  const files: Files = {};
  const walk = async (at: string): Promise<void> => {
    for (const { name, isDirectory, isSymbolicLink } of await vfs.readdir(`/project/${at}`)) {
      const path = `${at}${name}`;
      if (isSymbolicLink) files[path] = `-> ${await vfs.readlink(`/project/${path}`)}`;
      else if (isDirectory) await walk(`${path}/`);
      else files[path] = await vfs.readFileText(`/project/${path}`);
    }
  };
  await walk('');
  say(what, 'rifty, install()', end, files);
}
await beside.close();
