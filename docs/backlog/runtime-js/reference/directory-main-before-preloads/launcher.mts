// usage: tsx launcher.mts <rifty tree> <broken|gone> [<project dir>] [<-r module: wrap>] : a `.bin` launcher file beside `--import`
import { pathToFileURL } from 'node:url';

const [root, state, dir = '/proj', preload] = process.argv.slice(2) as string[];
const at = (path: string) => import(pathToFileURL(`${root}/packages/${path}`).href);
await at('runtime-js/src/builtins/index.ts');
const { MemoryFsSync, setSyncMirror } = await at('vfs/src/internal/index.ts');
const { runNodeEntry } = await at('runtime-js/src/builtins/node-entry.ts');
const { NodeProcess } = await at('runtime-js/src/builtins/process.ts');
const host = process;
const log = (text: string) => host.stdout.write(`${text}\n`);
Object.assign(globalThis, { __log: log });
const says = (what: string) => `globalThis.__log('${what} ' + __filename);`;
const pkg = `${dir}/node_modules/widget`;
const vfs = new MemoryFsSync();
setSyncMirror(vfs);
vfs.loadFixture({
  [`${dir}/pre.mjs`]: "globalThis.__log('pre');",
  [`${dir}/wrap.cjs`]:
    "const M = require('node:module'); const o = M.runMain; M.runMain = function (...a) { return o.apply(this, a); };",
  [`${dir}/node_modules/.bin/cli`]: "#!/usr/bin/env node\nimport('../widget/cli.js');\n",
  [`${pkg}/package.json`]: state === 'broken' ? '{' : '{"name":"widget"}',
  ...(state !== 'gone' && { [`${pkg}/cli.js`]: says('cli ran') }),
  // The launcher's `../widget/cli.js`, from the cwd.
  '/widget/cli.js': says('ANOTHER FILE ran'),
});
const guest = new NodeProcess();
guest.execArgv = [
  ...(preload ? ['-r', `${dir}/${preload}.cjs`] : []),
  '--import',
  `${dir}/pre.mjs`,
];
guest.env = {};
guest.argv = ['node', `${dir}/node_modules/.bin/cli`];
Object.defineProperty(globalThis, 'process', { value: guest, configurable: true });
guest.chdir(dir);
try {
  await runNodeEntry({ vfs, entryPath: guest.argv[1], cwd: dir, bin: true });
  await new Promise((done) => setTimeout(done, 50));
} catch (error) {
  const { code, message } = error as { code?: string; message: string };
  log(`${code} ${message.split('\n')[0]}`);
}
host.exit();
