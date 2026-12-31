// Install-script cases and their Node side: `node install-script-cases.mjs [id…]`.
// Each case: npm install --ignore-scripts in a fresh project (`git init` first for `git` cases),
// then `npm run <event>` in `dir`; prints the exit code and the files the script added, changed (~)
// or removed (-); a `git` case also prints `core.hooksPath` after its scripts.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const one = (spec, ...events) => ({
  id: spec,
  specs: [spec],
  dir: `node_modules/${spec.slice(0, spec.lastIndexOf('@'))}`,
  events,
});
const post = (...specs) => specs.map((spec) => one(spec, 'postinstall'));
const inst = (...specs) => specs.map((spec) => one(spec, 'install'));
const pre = (...specs) => specs.map((spec) => one(spec, 'preinstall'));
const root = (id, specs, scripts, files = {}, git = false) => ({
  id,
  specs,
  dir: '.',
  events: Object.keys(scripts),
  scripts,
  files,
  git,
});
const MS_PATCH = `diff --git a/node_modules/ms/index.js b/node_modules/ms/index.js
index ea734fb..1111111 100644
--- a/node_modules/ms/index.js
+++ b/node_modules/ms/index.js
@@ -1,3 +1,4 @@
+// patched
 /**
  * Helpers.
  */
`;
const SCHEMA = `generator client {
  provider = "prisma-client-js"
}
datasource db {
  provider = "sqlite"
  url = "file:./dev.db"
}
model User {
  id Int @id
}
`;

export const CASES = [
  ...post('core-js@3', 'core-js@2', 'core-js-pure@3', 'protobufjs@7', 'protobufjs@6'),
  ...post('@apollo/protobufjs@1', '@nestjs/core@10', 'msw@1', 'msw@2', '@firebase/util@1'),
  ...post('preact@8', 'vue-demi@0.14', '@scarf/scarf@1', 'es5-ext@0.10', 'ejs@2'),
  ...post('bootstrap-vue@2', 'highlight.js@9', 'simple-git-hooks@2', 'swiper@6', 'nx@20'),
  ...post('@swc/core@1', '@biomejs/biome@1', 'aws-sdk@2', 'svelte-preprocess@6', 'inferno@8'),
  ...post('tesseract.js@5', 'lefthook@2', 'gatsby-telemetry@4', '@prisma/engines@6'),
  ...post('esbuild@0.25'),
  one('husky@4', 'install', 'postinstall'),
  ...inst('sharp@0.33', '@parcel/watcher@2.6.0', '@parcel/watcher@2.5.1', 'bufferutil@4'),
  ...inst('utf-8-validate@6', 'msgpackr-extract@3', 'lmdb@3', 'better-sqlite3@12', 'sqlite3@5'),
  ...inst('bcrypt@5', 'ssh2@1', 'cpu-features@0.0.10', 'pre-commit@1', 'yorkie@2'),
  ...inst('secp256k1@5', 'keccak@3'),
  ...pre('yarn@1', 'prisma@6', 'prisma@7'),
  {
    id: 'prisma generate',
    specs: ['prisma@6', '@prisma/client@6'],
    dir: 'node_modules/@prisma/client',
    events: ['postinstall'],
    files: { 'prisma/schema.prisma': SCHEMA },
  },
  root('root prepare: husky@9, no .git', ['husky@9'], { prepare: 'husky' }),
  root('root prepare: husky@9, .git', ['husky@9'], { prepare: 'husky' }, {}, true),
  root('root prepare: husky install@8, .git', ['husky@8'], { prepare: 'husky install' }, {}, true),
  root(
    'root postinstall: patch-package',
    ['patch-package@8', 'ms@2.1.3'],
    { postinstall: 'patch-package' },
    { 'patches/ms+2.1.3.patch': MS_PATCH },
  ),
];

/** path → content hash; `.git`, npm's hidden lock and `.bin` are left out. */
function snapshot(root) {
  const files = new Map();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = path.posix.join(dir, entry.name);
      if (file === '.git' || entry.name === '.package-lock.json' || entry.name === '.bin') continue;
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile())
        files.set(
          file,
          createHash('md5')
            .update(fs.readFileSync(path.join(root, file)))
            .digest('hex'),
        );
    }
  };
  walk('.');
  return files;
}

function runCase({ id, specs, dir, events, scripts, files = {}, git }) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'install-script-'));
  // A real repository: husky asks git, and git takes a hand-made `.git` for none.
  if (git && spawnSync('git', ['init', '-q', '-b', 'main'], { cwd }).status !== 0)
    throw new Error(`${id}: git init failed`);
  const manifest = { name: 'app', version: '1.0.0', scripts };
  for (const [name, text] of Object.entries({
    'package.json': `${JSON.stringify(manifest, null, 2)}\n`,
    ...files,
  })) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    fs.writeFileSync(path.join(cwd, name), text);
  }
  const npm = (at, ...args) =>
    spawnSync('npm', args, { cwd: path.join(cwd, at), encoding: 'utf8', timeout: 120_000 });
  const install = npm('.', 'install', '--ignore-scripts', ...specs);
  console.log(`${id}: install ${install.status}`);
  let before = snapshot(cwd);
  for (const event of install.status === 0 ? events : []) {
    const run = npm(dir, 'run', event);
    const after = snapshot(cwd);
    const changed = [...after].filter(([k, v]) => before.get(k) !== v);
    console.log(`  ${event}: exit ${run.status ?? run.signal}`);
    for (const [k] of changed) console.log(`    ${before.has(k) ? '~' : '+'} ${k}`);
    for (const k of before.keys()) if (!after.has(k)) console.log(`    - ${k}`);
    before = after;
  }
  if (git) {
    const hooks = spawnSync('git', ['config', '--local', 'core.hooksPath'], {
      cwd,
      encoding: 'utf8',
    });
    console.log(`  core.hooksPath: ${hooks.stdout.trim() || `unset (git ${hooks.status})`}`);
  }
  fs.rmSync(cwd, { recursive: true, force: true });
}

if (import.meta.main) {
  const ids = process.argv.slice(2);
  for (const entry of CASES) if (!ids.length || ids.includes(entry.id)) runCase(entry);
}
