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
    let bytes = fs.readFileSync(path);
    // pnpm embeds the absolute project root in the package's private shell shim.
    if (path.endsWith('/node_modules/semver/node_modules/.bin/semver')) {
      const shim = bytes.toString('utf8');
      const prefix = `${process.cwd()}/node_modules/`;
      if (!shim.includes(`# cmd-shim-target=${prefix}`)) throw Error(path);
      bytes = Buffer.from(shim.replaceAll(prefix, '<root>/node_modules/'));
    }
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
        if (fs.existsSync('pnpm-workspace.yaml')) {
          const roots = Object.keys(meta.projects);
          if (roots.length !== 1 || roots[0] !== process.cwd()) throw Error(path);
          meta.projects = { '.': meta.projects[process.cwd()] };
        }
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
const project = { tree, lock: fs.readFileSync('pnpm-lock.yaml', 'base64') };
if (process.argv[2] === 'tree') {
  // npm's global prefix: the pnpm package and its four bin links.
  const count = tree.length;
  process.chdir(process.argv[3]);
  for (const path of ['bin/pn', 'bin/pnpm', 'bin/pnpx', 'bin/pnx', 'lib/node_modules/pnpm'])
    visit(path);
  console.log(JSON.stringify({ ...project, global: tree.splice(count) }));
} else {
  inspectStore();
}

function inspectStore() {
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
  // A standalone export must need neither Node's WAL nor Workbench's rollback journal.
  for (const sidecar of [`${index}-wal`, `${index}-journal`]) {
    if (fs.existsSync(sidecar) && fs.statSync(sidecar).size)
      throw Error(`unsettled store: ${sidecar}`);
  }

  console.log(
    JSON.stringify({
      ...project,
      contentFiles: contents.length,
      contentDigest: createHash('sha256').update(JSON.stringify(contents)).digest('hex'),
      linked,
      index: fs.readFileSync(index, 'base64'),
    }),
  );

  const stale = JSON.stringify({ name: 'app', private: true, dependencies: { express: '^4.0.0' } });
  if (process.argv[2] === 'repeat') {
    fs.rmSync('node_modules', { recursive: true });
    if (fs.existsSync('node_modules')) throw Error('node_modules survived removal');
    fs.copyFileSync('package.json', '../current.json');
    fs.writeFileSync('package.json', stale);
  } else if (process.argv[2] === 'stale') {
    if (fs.existsSync('node_modules') || fs.readFileSync('package.json', 'utf8') !== stale)
      throw Error('frozen refusal changed the project');
    fs.renameSync('../current.json', 'package.json');
  }
}
