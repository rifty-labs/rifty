const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { join } = require('node:path');

if (process.argv[2] === 'remove') {
  fs.rmSync('node_modules', { recursive: true });
  if (fs.existsSync('node_modules')) throw Error('node_modules survived removal');
  process.exit(0);
}

const tree = [];
let linked = 0;
function visit(path) {
  const st = fs.lstatSync(path);
  const mode = st.mode & 0o7777;
  if (st.isSymbolicLink()) tree.push([path, mode, 'link', fs.readlinkSync(path)]);
  else if (st.isDirectory()) {
    tree.push([path, mode, 'dir']);
    for (const name of fs.readdirSync(path).sort()) visit(join(path, name));
  } else {
    if (st.nlink > 1) linked++;
    const bytes = fs.readFileSync(path);
    if (
      path === 'node_modules/.modules.yaml' ||
      path === 'node_modules/.pnpm-workspace-state-v1.json'
    ) {
      const meta = JSON.parse(bytes);
      if (path.endsWith('.yaml')) {
        if (meta.storeDir !== store || new Date(meta.prunedAt).toUTCString() !== meta.prunedAt)
          throw Error(path);
        meta.storeDir = undefined;
        meta.prunedAt = undefined;
      } else {
        if (!Number.isSafeInteger(meta.lastValidatedTimestamp)) throw Error(path);
        meta.lastValidatedTimestamp = undefined;
      }
      tree.push([path, mode, 'file', meta]);
    } else
      tree.push([
        path,
        mode,
        'file',
        bytes.length,
        createHash('sha256').update(bytes).digest('hex'),
      ]);
  }
}
const store = join(process.env.HOME, '.local/share/pnpm/store/v11');
const files = join(store, 'files');
visit('.');
console.log(
  JSON.stringify({
    tree,
    lock: fs.readFileSync('pnpm-lock.yaml', 'base64'),
    contentFiles: fs
      .readdirSync(files)
      .reduce((n, dir) => n + fs.readdirSync(join(files, dir)).length, 0),
    linked,
    index: fs.existsSync(join(store, 'index.db')),
  }),
);
