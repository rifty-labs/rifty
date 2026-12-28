/**
 * A project rifty's npm installed, a program or a typed line that takes its `node_modules` away, then
 * `npm install` again. Node 24.16.0 + npm 11.21.3 take the same steps over the same registry.
 */
import { createHash } from 'node:crypto';
import type { RequestListener } from 'node:http';
import { gzipSync } from 'node:zlib';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  padToBlock,
} from '../../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { registryUpstream } from '../../../tools/registry/src/registry-mode.ts';

const bin = (name: string) => `#!/usr/bin/env node\nconsole.log('${name}');\n`;
const PACKAGES: Readonly<Record<string, { fields: object; files: Record<string, string> }>> = {
  'plain@1.0.0': {
    fields: { bin: { plain: 'bin/plain.js' } },
    files: { 'bin/plain.js': bin('plain') },
  },
  '@scope/tool@1.0.0': {
    fields: { bin: { scoped: 'cli.js' } },
    files: { 'cli.js': bin('scoped') },
  },
  'leaf@1.0.0': { fields: {}, files: { 'index.js': 'module.exports = 1;\n' } },
};

// npm on Node swaps this host for its registry (`replace-registry-host`); rifty asks its own.
const upstream = new URL(registryUpstream({})).origin;
const published = Object.entries(PACKAGES).map(([key, { fields, files }]) => {
  const at = key.lastIndexOf('@');
  const [name, version] = [key.slice(0, at), key.slice(at + 1)];
  const manifest = { name, version, ...fields };
  const all = { 'package.json': JSON.stringify(manifest), ...files };
  const members = Object.entries(all).flatMap(([path, text]) => {
    const body = new TextEncoder().encode(text);
    return [buildHeader(`package/${path}`, body.length, '0', { mode: 0o644 }), padToBlock(body)];
  });
  const tarball = gzipSync(concat(...members, TAR_TRAILER));
  const path = `/${name}/-/${name.split('/').at(-1)}-${version}.tgz`;
  const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  return {
    name,
    version,
    path,
    tarball,
    entry: { ...manifest, dist: { tarball: `${upstream}${path}`, integrity } },
  };
});

export const registry: RequestListener = (request, response) => {
  const path = decodeURIComponent(request.url ?? '/');
  request.resume();
  const file = published.find((entry) => entry.path === path);
  if (file) return response.end(file.tarball);
  const versions = published.filter(({ name }) => path === `/${name}`);
  if (versions.length === 0) return response.writeHead(404).end('{"error":"Not found"}');
  response.setHeader('content-type', 'application/json');
  response.end(
    JSON.stringify({
      name: versions[0]!.name,
      'dist-tags': { latest: versions.at(-1)!.version },
      versions: Object.fromEntries(versions.map(({ version, entry }) => [version, entry])),
    }),
  );
};

const PROJECT = {
  'package.json': `${JSON.stringify(
    {
      name: 'app',
      version: '1.0.0',
      scripts: { clean: 'rm -rf node_modules' },
      dependencies: { '@scope/tool': '1.0.0', leaf: '1.0.0', plain: '1.0.0' },
    },
    null,
    2,
  )}\n`,
  '.npmrc':
    'update-notifier=false\nprogress=false\ncolor=false\nunicode=false\naudit=false\nfund=false\n',
};

const walk =
  "const fs = require('fs'); const go = (p) => { if (fs.lstatSync(p).isDirectory()) { for (const n of fs.readdirSync(p)) go(p + '/' + n); fs.rmdirSync(p); } else fs.unlinkSync(p); }; go('node_modules')";

/** What a program does to take `node_modules` away, each as on Node. */
export const WAYS = {
  // rimraf's own strategy beside `fs.rm`, in each of fs's three styles.
  walk,
  walkCallback:
    "const fs = require('fs'); const go = (p, cb) => fs.lstat(p, (e, s) => { if (e) return cb(e); if (!s.isDirectory()) return fs.unlink(p, cb); fs.readdir(p, (e, names) => { if (e) return cb(e); let i = 0; const next = (e) => { if (e) return cb(e); if (i === names.length) return fs.rmdir(p, cb); go(p + '/' + names[i++], next); }; next(); }); }); go('node_modules', (e) => { if (e) throw e; })",
  walkPromises:
    "const fs = require('fs').promises; const go = async (p) => { if ((await fs.lstat(p)).isDirectory()) { for (const n of await fs.readdir(p)) await go(p + '/' + n); await fs.rmdir(p); } else await fs.unlink(p); }; go('node_modules')",
  // npm ci's: what is in it, each on its own, the directory stays; a failure is told at the end.
  contents:
    "const fs = require('fs'); for (const n of fs.readdirSync('node_modules')) try { fs.rmSync('node_modules/' + n, { recursive: true, force: true }); } catch (e) { console.error(e.code, n); process.exitCode = 1; }",
  contentsCallback:
    "const fs = require('fs'); for (const n of fs.readdirSync('node_modules')) fs.rm('node_modules/' + n, { recursive: true, force: true }, (e) => { if (e) { console.error(e.code, n); process.exitCode = 1; } })",
  contentsPromises:
    "const fs = require('fs'); Promise.all(fs.readdirSync('node_modules').map((n) => fs.promises.rm('node_modules/' + n, { recursive: true, force: true }))).catch((e) => { console.error(e.code); process.exitCode = 1; })",
  // `node` on PATH: an SDK's execPath names no file (docs/backlog/runtime-js/exec-path-is-no-file.md).
  // Async: no-COI has no sync child (NotImplementedError).
  child: `require('child_process').spawn('node', ['-e', ${JSON.stringify(walk)}], { stdio: 'inherit' }).on('exit', (c) => { process.exitCode = c; })`,
  rmSync: "require('fs').rmSync('node_modules', { recursive: true, force: true })",
  promises: "require('fs').promises.rm('node_modules', { recursive: true, force: true })",
  callback:
    "require('fs').rm('node_modules', { recursive: true, force: true }, (e) => { if (e) throw e; })",
  rename:
    "const fs = require('fs'); fs.renameSync('node_modules', 'gone'); fs.rmSync('gone', { recursive: true })",
} as const;

/** Typed in a terminal in the project. */
export const LINES = {
  terminal: 'rm -rf node_modules',
  terminalEach: 'rm -rf node_modules/.[!.]* node_modules/*',
  // No `-f`: rm looks at each operand before it removes it.
  terminalEachLooks: 'rm -r node_modules/.[!.]* node_modules/*',
  // Its dot-entries stay, as on Node: `.bin`, `.package-lock.json` and (rifty) the claim (ADR-0307).
  terminalStar: 'rm -rf node_modules/*',
} as const;

export const RECORD = 'node_modules/.rifty-install-stamp.json';

/**
 * `node clean.cjs <npm-cli.js> <rifty|npm> <dir> <phase>`: `setup` makes `<dir>` with PROJECT and
 * installs; `script` runs `npm run clean`; a WAYS name runs that program; `look` only looks;
 * `install` installs again. Prints `clean {…}` with what the command printed and the tree.
 */
export const CLEAN = `const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
process.umask(0o022);
process.env.PATH ||= path.dirname(process.execPath) + ':/usr/bin:/bin';
const [given, own, dir, phase] = process.argv.slice(2);
const cli = path.resolve(given);
const ways = ${JSON.stringify(WAYS)};
if (phase === 'setup') {
  fs.mkdirSync(dir);
  for (const [name, text] of Object.entries(${JSON.stringify(PROJECT)})) fs.writeFileSync(path.join(dir, name), text);
}
process.chdir(dir);
const here = process.cwd();
const tree = () => {
  const out = {};
  const walk = (rel) => {
    for (const name of fs.readdirSync(rel || '.').sort()) {
      const at = rel ? rel + '/' + name : name;
      const stat = fs.lstatSync(at);
      if (stat.isSymbolicLink()) out[at] = 'link';
      else if (stat.isDirectory()) { out[at] = 'dir'; walk(at); }
      else out[at] = 'file';
    }
  };
  walk('');
  return out;
};
const clean = (text) => text.replaceAll(here, '<here>').replace(/ in \\d+(?:\\.\\d+)?(?:ms|s|m)\\n/g, ' in <time>\\n');
const npm = (words, done) => own === 'rifty' ? cp.exec(['npm', ...words].join(' '), done) : cp.execFile(process.execPath, [cli, ...words], done);
new Promise((resolve) => {
  const done = (error, stdout, stderr) => resolve({ code: error ? (error.code ?? error.signal) : 0, stdout: clean(stdout), stderr: clean(stderr) });
  if (phase === 'setup' || phase === 'install') npm(['install'], done);
  else if (phase === 'script') npm(['run', 'clean'], done);
  else if (phase === 'look') done(null, '', '');
  else cp.execFile(process.execPath, ['-e', ways[phase]], done);
}).then((got) => console.log('clean ' + JSON.stringify({ phase, ...got, tree: tree() })));
`;

export interface Step {
  readonly phase: string;
  readonly code: number | string;
  readonly stdout: string;
  readonly stderr: string;
  readonly tree: Record<string, string>;
}

export const stepOf = (out: string): Step =>
  JSON.parse(/^clean (.*)$/m.exec(out)?.[1] ?? JSON.stringify({ phase: '?', out }));

/**
 * What both sides must agree on. An install: its exit and the tree it leaves, not its words (rifty's
 * npm prints its own); the claim it leaves is visible on rifty (declared:
 * `docs/backlog/npm-client/install-record-visible-in-node-modules.md`), as after `terminalStar`
 * (ADR-0307: packages removed keep it). A removal: all of it; the claim must be gone, as nothing is there on Node.
 */
export function compared(way: string, steps: readonly Step[]) {
  return steps.map(({ phase, code, stdout, stderr, tree }) => {
    const install = phase === 'setup' || phase === 'install';
    const { [RECORD]: _claim, ...rest } = tree;
    const kept = install || way === 'terminalStar' ? rest : tree;
    return install ? { phase, code, tree: kept } : { phase, code, stdout, stderr, tree: kept };
  });
}

export const ALL_WAYS: readonly string[] = [...Object.keys(WAYS), 'script', ...Object.keys(LINES)];
