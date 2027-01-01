// pnpm exec tsx <this>, from the root of a checkout, TMPDIR set. An optional `file:` directory that needs a package
// through another directory: npm 11.21.3 beside rifty, one local registry.
const R = process.cwd();
const { RegistryClient, install } = await import(`${R}/packages/npm-client/src/index.ts`);
const { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } = await import(
  `${R}/packages/vfs/src/internal/index.ts`
);
const { npmBesideRifty } = await import(`${R}/tests/integration/fixtures/npm-beside-rifty.ts`);

const beside = await npmBesideRifty(
  {
    post: { '1.0.0': { scripts: { postinstall: 'echo ran > "$INIT_CWD/ran"' } } },
    '@acme/secret': { '1.0.0': {} },
  },
  {},
  { '@acme/secret': 404 }, // without the key
);
const host: string[] = [];
console.warn = (...args) => void host.push(args.join(' '));

const key = ['//registry.npmjs.org/', `${beside.origin.replace('http:', '')}/`]
  .map((at) => `${at}:_authToken=npm_S3cret\n`)
  .join('');
const directory = (name: string, dependencies: object) => ({
  [`${name}/package.json`]: JSON.stringify({ name, version: '1.0.0', dependencies }),
});
const project = (...directories: object[]): Record<string, string> =>
  Object.assign(
    {
      'package.json': '{"name":"app","version":"1.0.0","optionalDependencies":{"a":"file:a"}}',
      '.npmrc': key,
    },
    ...directories,
  );
const shapes = (name: string) => ({
  [`a -> ${name}`]: project(directory('a', { [name]: '1.0.0' })),
  [`a -> b -> ${name}`]: project(
    directory('a', { b: 'file:../b' }),
    directory('b', { [name]: '1.0.0' }),
  ),
  [`a <-> b -> ${name}`]: project(
    directory('a', { b: 'file:../b' }),
    directory('b', { a: 'file:../a', [name]: '1.0.0' }),
  ),
});

async function nobodyRunsScripts(files: Record<string, string>) {
  const memory = createMemoryFs();
  const vfs = new LinkResolvingVfs(memory.vfs, new LinkResolvingFsSync(memory.fsSync));
  for (const [path, text] of Object.entries(files)) {
    await vfs.mkdir(`/project/${path}`.replace(/\/[^/]+$/, ''), { recursive: true });
    await vfs.writeFile(`/project/${path}`, text);
  }
  const registry = new RegistryClient({ baseUrl: beside.origin, maxRetries: 0 });
  const lines: string[] = [];
  host.length = 0;
  const onWarning = (line: string) => void lines.push(line);
  const end = await install({ vfs, cwd: '/project', registry, onWarning }).then(
    () => 'resolves',
    (error: Error) => error.message,
  );
  const there = await vfs.exists('/project/node_modules/post/package.json');
  return `${end}, post ${there ? 'there' : 'absent'}, onWarning ${lines.length}, console ${host.length}`;
}

try {
  for (const [shape, files] of Object.entries(shapes('post'))) {
    const npm = await beside.npm(files, 'npm install');
    const there = 'node_modules/post/package.json' in npm.installed;
    console.log(
      `${shape} | npm: exit ${npm.code}, post ${there ? 'there' : 'absent'}, script ${'ran' in npm.own ? 'ran' : 'did not run'} | rifty, nobody runs scripts: ${await nobodyRunsScripts(files)}`,
    );
  }
  for (const [shape, files] of Object.entries(shapes('@acme/secret'))) {
    const line = 'npm install 2>&1 >/dev/null';
    const said = [];
    for (const [who, run] of [
      ['npm', beside.npm],
      ['rifty, terminal', beside.riftyOn('coi')],
    ] as const) {
      const { code, output, installed } = await run(files, line);
      const there = 'node_modules/@acme/secret/package.json' in installed;
      const lines = output.split('\n').filter(Boolean).length;
      said.push(`${who}: exit ${code}, ${there ? 'there' : 'absent'}, ${lines} warnings`);
    }
    console.log(`${shape}, key | ${said.join(' | ')}`);
  }
} finally {
  await beside.close();
}
