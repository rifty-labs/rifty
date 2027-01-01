// Probe, not a lane test: one real npm 11.21.3 run — can an override free only one edge by its spec, with no names
// of the packages between? (Arborist `override-set.js` `getEdgeRule`: a rule fits an edge by name, then by
// `semver.intersects(edge spec, key spec)`; the nearest set's rules come first.)
// Run from the repo root, TMPDIR set: node docs/backlog/npm-client/reference/sass-override-edge-spec-probe.mjs
// Output of 2027-01-01: sass-override-edge-spec-probe.out. sass-embedded's own edge to sass is written as
// `1.100.0 || 0.0.0-twin` (as rifty could write its injected edge); sass-embedded-all-unknown's is `1.100.0`.
// Rule order in sass-embedded's set: `sass@0.0.0-twin: "*"` first, then the project's `sass: 1.99.0`.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const tmp = process.env.TMPDIR;
if (!tmp) throw new Error('TMPDIR unset');
const dir = mkdtempSync(join(tmp, 'd16-edge-'));
execFileSync('tar', [
  'xzf',
  'tools/node-parity-runner/fixtures/npm/vendor/npm-11.21.3.tgz',
  '-C',
  dir,
]);
const npmCli = join(dir, 'package/bin/npm-cli.js');

const tar = (name, version) => {
  const body = Buffer.from(JSON.stringify({ name, version }));
  const header = Buffer.alloc(512);
  header.write('package/package.json');
  header.write('0000644\0', 100);
  header.write('0000000\0', 108);
  header.write('0000000\0', 116);
  header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write('00000000000\0', 136);
  header.write('        ', 148);
  header.write('0', 156);
  header.write('ustar\0', 257);
  header.write('00', 263);
  let sum = 0;
  for (const b of header) sum += b;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
  return gzipSync(Buffer.concat([header, body, pad, Buffer.alloc(1024)]));
};
const PKGS = {
  'sass-embedded': {
    '1.100.0': {
      dependencies: { sass: '1.100.0 || 0.0.0-twin' },
      optionalDependencies: { 'sass-embedded-all-unknown': '1.100.0' },
    },
  },
  'sass-embedded-all-unknown': { '1.100.0': { dependencies: { sass: '1.100.0' } } },
  sass: { '1.100.0': {}, '1.99.0': {} },
};
let origin = '';
const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url.slice(1));
  const m = /^(.+)\/-\/(.+)\.tgz$/.exec(path);
  if (m) return res.end(tar(m[1], m[2]));
  const v = PKGS[path];
  if (!v) return res.writeHead(404).end();
  res.end(
    JSON.stringify({
      name: path,
      'dist-tags': { latest: Object.keys(v)[0] },
      versions: Object.fromEntries(
        Object.entries(v).map(([ver, f]) => [
          ver,
          { name: path, version: ver, ...f, dist: { tarball: `${origin}/${path}/-/${ver}.tgz` } },
        ]),
      ),
    }),
  );
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
origin = `http://127.0.0.1:${server.address().port}`;
const app = join(dir, 'app');
mkdirSync(app);
const overrides = { 'sass-embedded': { 'sass@0.0.0-twin': '*', sass: '1.99.0' } };
writeFileSync(
  join(app, 'package.json'),
  JSON.stringify({
    name: 'app',
    version: '1.0.0',
    dependencies: { 'sass-embedded': '1.100.0' },
    overrides,
  }),
);
const env = {
  ...process.env,
  HOME: dir,
  npm_config_globalconfig: join(dir, 'g.npmrc'),
  npm_config_registry: `${origin}/`,
};
const { execFile } = await import('node:child_process');
const run = (args) =>
  new Promise((resolve) =>
    execFile(process.execPath, [npmCli, ...args], { cwd: app, env }, (e, _so, se) =>
      resolve({ code: e?.code ?? 0, se }),
    ),
  );
const r = await run(['install', '--package-lock-only', '--no-audit', '--no-fund']);
console.log('overrides', JSON.stringify(overrides));
console.log(
  'npm install --package-lock-only exit',
  r.code,
  r.se
    .split('\n')
    .filter((l) => /npm error/.test(l))
    .join(' | '),
);
const lock = JSON.parse(readFileSync(join(app, 'package-lock.json'), 'utf8'));
for (const [p, e] of Object.entries(lock.packages))
  if (p) console.log(' ', p, e.version, e.dependencies ? JSON.stringify(e.dependencies) : '');
server.close();
if (dir.startsWith(`${tmp}/d16-edge-`)) rmSync(dir, { recursive: true, force: true });
