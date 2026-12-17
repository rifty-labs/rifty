const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { join } = require('node:path');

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
const contents = fs
  .readdirSync(files)
  .sort()
  .flatMap((dir) =>
    fs
      .readdirSync(join(files, dir))
      .sort()
      .map((name) => {
        const path = join(dir, name);
        const st = fs.lstatSync(join(files, path));
        if (!st.isFile()) throw Error(path);
        return [
          path,
          st.mode & 0o7777,
          st.size,
          createHash('sha256')
            .update(fs.readFileSync(join(files, path)))
            .digest('hex'),
        ];
      }),
  );
const index = join(store, 'index.db');
if (fs.existsSync(`${index}-wal`) && fs.statSync(`${index}-wal`).size)
  throw Error('uncheckpointed store');

console.log(
  JSON.stringify({
    tree,
    lock: fs.readFileSync('pnpm-lock.yaml', 'base64'),
    contentFiles: contents.length,
    contentDigest: createHash('sha256').update(JSON.stringify(contents)).digest('hex'),
    linked,
    index: fs.readFileSync(index, 'base64'),
  }),
);

if (process.argv[2] === 'remove') {
  fs.rmSync('node_modules', { recursive: true });
  if (fs.existsSync('node_modules')) throw Error('node_modules survived removal');
}
