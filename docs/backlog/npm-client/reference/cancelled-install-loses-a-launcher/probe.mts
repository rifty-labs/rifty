// pnpm exec tsx probe.mts: who holds `.bin/tool` after an install cancelled by Ctrl-C, and after the next one;
// npm 11.21.3 beside rifty, over one local registry. Set TMPDIR first, to a directory outside a checkout
// (docs/process/rules/temp-files.md): npm runs there, with a cache and a home of its own.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RegistryClient, install } from '../../../../../packages/npm-client/src/index.ts';
import { createMemoryFs } from '../../../../../packages/vfs/src/internal/index.ts';
import { npmBesideRifty } from '../../../../../tests/integration/fixtures/npm-beside-rifty.ts';

if (!process.env.TMPDIR) throw new Error('TMPDIR is not set');
const tool = { '1.0.0': { bin: { tool: 'index.js' } } };
const optional = (event: string) => ({
  '1.0.0': { dependencies: { 'aa-tool': '1.0.0' }, scripts: { [event]: 'exit 1' } },
});
const both = await npmBesideRifty({
  'aa-tool': tool,
  'zz-tool': tool,
  'fails-preinstall': optional('preinstall'),
  'fails-postinstall': optional('postinstall'),
  // npm is the parent of a script's shell.
  cancels: { '1.0.0': { scripts: { postinstall: 'kill -INT $PPID; sleep 1' } } },
});
// Ctrl-C while npm takes the launcher away: after its scripts, before its lock.
const late = join(process.env.TMPDIR, `late-${process.pid}.mjs`);
await writeFile(
  late,
  `import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const { rm } = fs;
fs.rm = (path, ...rest) => {
  if (String(path).endsWith('/.bin/tool') && new Error().stack.includes('removeTrash')) {
    console.error('SIGINT in removeTrash');
    process.kill(process.pid, 'SIGINT');
  }
  return rm(path, ...rest);
};
syncBuiltinESMExports();
`,
);
const manifest = (optionalDependencies: object) =>
  JSON.stringify({
    ...{ name: 'app', version: '1.0.0', dependencies: { 'zz-tool': '1.0.0' } },
    optionalDependencies,
  });
type Client = (text: string, cancel?: 'scripts' | 'late') => Promise<string>;
const said = (exit: string, holder: string | undefined, hasOptional: boolean) =>
  `${exit}, tool: ${holder ?? 'none'}${hasOptional ? ', lock has the optional package' : ''}`;

async function npm(): Promise<Client> {
  const project = await both.npmProject();
  return async (text, cancel) => {
    await project.write({ 'package.json': text });
    const line = `${cancel === 'late' ? `NODE_OPTIONS=--import=${late} ` : ''}npm install`;
    const { code, output, commands, own } = await project.run(line);
    if (cancel === 'late' && !output.includes('SIGINT in removeTrash')) return 'never there';
    const lock = own['package-lock.json'] ?? '';
    return said(`exit ${code}`, commands['node_modules/.bin/tool'], lock.includes('fails-'));
  };
}

async function rifty(): Promise<Client> {
  const { vfs, fsSync } = createMemoryFs();
  await vfs.mkdir('/app', { recursive: true });
  const registry = new RegistryClient({ baseUrl: both.origin, maxRetries: 0 });
  return async (text, cancel) => {
    const control = new AbortController();
    const stop = () => control.abort(new Error('^C'));
    await vfs.writeFile('/app/package.json', text);
    const exit = await install({
      ...{ vfs, cwd: '/app', registry, signal: control.signal },
      ...(cancel === 'late' && { beforeLock: async () => stop() }),
      scripts: {
        rename: async (from, to) => fsSync.renameSync(from, to),
        remove: (path) => vfs.rm(path, { recursive: true, force: true }),
        async run({ command }) {
          if (command.startsWith('kill')) stop();
          return { code: command === 'exit 1' ? 1 : 0, signal: null, stdout: '', stderr: '' };
        },
      },
    }).then(
      () => 'done',
      (error) => `rejected (${error.message})`,
    );
    const target = await vfs.readlink('/app/node_modules/.bin/tool').catch(() => '');
    const lock = await vfs.readFileText('/app/package-lock.json');
    return said(exit, /\.\.\/([^/]+)\//.exec(target)?.[1], lock.includes('fails-'));
  };
}

console.log(`node ${process.version}`);
for (const fails of ['fails-preinstall', 'fails-postinstall'])
  for (const cancel of ['scripts', 'late'] as const)
    for (const [name, open] of Object.entries({ npm, rifty })) {
      const wanted = { [fails]: '1.0.0', ...(cancel === 'scripts' && { cancels: '1.0.0' }) };
      console.log(
        `\n${fails}, cancelled ${cancel === 'late' ? 'before the lock' : 'in a script'}, ${name}`,
      );
      const start = async () => {
        const run = await open();
        return { run, before: await run(manifest({})), cut: await run(manifest(wanted), cancel) };
      };
      const first = await start();
      console.log(`  before     ${first.before}\n  cancelled  ${first.cut}`);
      console.log(`  the same install again    ${await first.run(manifest({ [fails]: '1.0.0' }))}`);
      console.log(`  or without the optional   ${await (await start()).run(manifest({}))}`);
    }
await both.close();
