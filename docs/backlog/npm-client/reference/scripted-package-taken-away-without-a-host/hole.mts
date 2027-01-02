// pnpm exec tsx <this>, from the root of a checkout, TMPDIR set. `post` is there, its script has run; its command is
// deleted or not; then an install where nobody runs scripts. Made for prototype 1.
const R = process.cwd();
const { RegistryClient, install } = await import(`${R}/packages/npm-client/src/index.ts`);
const { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } = await import(
  `${R}/packages/vfs/src/internal/index.ts`
);
const { npmBesideRifty } = await import(`${R}/tests/integration/fixtures/npm-beside-rifty.ts`);
const beside = await npmBesideRifty({
  post: { '1.0.0': { bin: { pt: 'index.js' }, scripts: { postinstall: 'build' } } },
});
console.warn = () => {};
try {
  for (const field of ['optionalDependencies', 'dependencies'])
    for (const isDeleted of [false, true]) {
      const memory = createMemoryFs();
      const vfs = new LinkResolvingVfs(memory.vfs, new LinkResolvingFsSync(memory.fsSync));
      await vfs.mkdir('/project');
      const manifest = { name: 'app', version: '1.0.0', [field]: { post: '1.0.0' } };
      await vfs.writeFile('/project/package.json', JSON.stringify(manifest));
      const told: string[] = [];
      const run = (options: object) =>
        install({
          ...{ vfs, cwd: '/project', onWarning: (line: string) => void told.push(line) },
          registry: new RegistryClient({ baseUrl: beside.origin, maxRetries: 0 }),
          ...options,
        }).then(
          () => 'resolves',
          (error: Error) => `rejects: ${error.message.split(' (')[0]}`,
        );
      await run({
        scripts: {
          run: async ({ path }: { path: string }) => {
            await vfs.writeFile(`${path}/built`, '');
            return { code: 0, signal: null, stdout: '', stderr: '' };
          },
          rename: async () => {},
          remove: (path: string) => vfs.rm(path, { recursive: true, force: true }),
        },
      });
      if (isDeleted) await vfs.rm('/project/node_modules/.bin/pt');
      const end = await run({});
      const is = async (path: string) =>
        (await vfs.exists(`/project/node_modules/post/${path}`)) ? 'there' : 'absent';
      console.log(
        `${field}, its command ${isDeleted ? 'deleted' : 'there'} | ${end}, post ${await is('package.json')}, what its script made ${await is('built')}, warnings ${told.length}`,
      );
    }
} finally {
  await beside.close();
}
