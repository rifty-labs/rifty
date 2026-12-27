// Every way a file of the project is written reaches a watcher of another process: argv = the ways.
const { exec, spawn } = require('node:child_process');
const fs = require('node:fs');

/** A WASI program: `path_open` of `w-self` in its first directory, `fd_write` of `from wasi`. */
const WASI_WRITER =
  'AGFzbQEAAAABGQNgCX9/f39/fn5/fwF/YAR/f39/AX9gAAACRgIWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQlwYXRoX29wZW4AABZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxCGZkX3dyaXRlAAEDAgECBQMBAAEHEwIGbWVtb3J5AgAGX3N0YXJ0AAIKKAEmAEEDQQBBAEEGQQBCwABCAEEAQTAQABpBMCgCAEEQQQFBNBABGgsLJwMAQQALBnctc2VsZgBBEAsIIAAAAAkAAAAAQSALCWZyb20gd2FzaQ==';

const sh = (line) => () =>
  exec(line, (error, _out, stderr) => error && console.log(`failed: ${line}: ${stderr}`));
const ways = {
  self: () => fs.writeFileSync('w-self', '1'),
  handle: () => {
    const fd = fs.openSync('w-self', 'r+');
    fs.writeSync(fd, 'handle');
    fs.closeSync(fd);
  },
  append: () => fs.appendFileSync('w-self', '+'),
  truncate: () => fs.truncateSync('w-self', 1),
  utimes: () => fs.utimesSync('w-self', 1, 1),
  wasi: () => {
    const { WASI } = require('node:wasi');
    const wasi = new WASI({ version: 'preview1', preopens: { '/': process.cwd() } });
    const module = new WebAssembly.Module(Buffer.from(WASI_WRITER, 'base64'));
    wasi.start(new WebAssembly.Instance(module, wasi.getImportObject()));
  },
  rename: () => fs.renameSync('w-self', 'w-rename'),
  promise: () => fs.promises.writeFile('w-promise', '1'),
  stream: () => fs.createWriteStream('w-stream').end('1'),
  child: () => spawn('node', ['-e', "require('fs').writeFileSync('w-child', '1')"]),
  thread: () =>
    new (require('node:worker_threads').Worker)("require('fs').writeFileSync('w-thread', '1')", {
      eval: true,
    }),
  sh: sh('echo 1 > w-sh'),
  mkdir: sh('mkdir w-mkdir'),
  cp: sh('cp w-sh w-cp'),
  mv: sh('mv w-cp w-mv'),
  rm: sh('rm w-mv'),
  chmod: sh('node -e "fs.chmodSync(\'w-sh\', 0o600)"'),
  link: sh("node -e \"fs.symlinkSync('w-sh', 'w-link')\""),
  git: sh('git init w-git'),
  npm: sh('npm install --no-audit --no-fund'),
  host: () => console.log('host: write'),
  hostRemove: () => console.log('host: remove'),
};
/** What its event names, when not `w-<way>`. */
const NAMES = {
  handle: 'w-self',
  append: 'w-self',
  truncate: 'w-self',
  utimes: 'w-self',
  wasi: 'w-self',
  rm: 'w-mv',
  chmod: 'w-sh',
  npm: 'node_modules/callsites',
  hostRemove: 'w-host',
};

let heard = () => {};
const watcher = fs.watch('.', { recursive: true }, (_event, name) => heard(name));
(async () => {
  for (const way of process.argv.slice(2)) {
    await new Promise((resolve) => {
      heard = (name) => name === (NAMES[way] ?? `w-${way}`) && resolve();
      ways[way]();
    });
    console.log(way);
  }
  watcher.close();
})();
