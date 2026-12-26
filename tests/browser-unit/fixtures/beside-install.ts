import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
} from '../../../packages/npm-client/src/_test-fixtures/tar-builder.ts';

/** Writes where a tool keeps its cache, `argv[2]`, and says when it began and ended. */
const cache = `
const fs = require('fs');
fs.writeFileSync('began.txt', '');
fs.mkdirSync('node_modules/.vite', { recursive: true });
fs.writeFileSync('node_modules/.vite/' + process.argv[2], 'cached');
console.log('cached');
`;

/** A server that answers itself, and a file written after each answer; `own`: it installs too.
 * `say`: a dot for each round. */
const program = `
const http = require('http'), fs = require('fs'), cp = require('child_process');
let rounds = 0, ended = false;
const server = http.createServer((_request, response) => response.end('ok')).listen(0, () => {
  const { port } = server.address();
  const round = () => http.get({ port }, (response) => {
    response.resume().on('end', () => {
      fs.writeFileSync('rounds.txt', String(++rounds));
      if (process.argv[3] === 'say') process.stdout.write('.');
      if (ended || fs.existsSync('stop.txt')) server.close();
      else setTimeout(round, 10);
    });
  });
  round();
  if (process.argv[2] === 'own') cp.exec('npm install', (error, stdout, stderr) => {
    console.log(error ? stdout + stderr : 'installed ' + require('ms')('1h'));
    ended = true;
  });
});
`;
export const FILES = {
  'package.json': JSON.stringify({ name: 'app', dependencies: { ms: '2.0.0' } }),
  'server.cjs': program,
  'cache.cjs': cache,
  /** Runs until it is stopped. */
  'stays.cjs': "require('fs').writeFileSync('stays.txt', ''); setInterval(() => {}, 1000);",
  'starts.cjs': `
const cp = require('child_process');
if (process.argv[2] === 'spawnSync') cp.spawnSync(process.execPath, ['stays.cjs']);
else cp.execSync('node stays.cjs');
`,
  /** Stops its npm, and stops it again; before that a program waits for that npm.
   * The page writes `downloading.txt` once that npm downloads. */
  'stopped.cjs': `
const fs = require('fs'), cp = require('child_process');
const npm = cp.spawn('npm', ['install'], { stdio: 'ignore' });
npm.on('exit', (code, signal) => console.log(code !== 0 || signal !== null ? 'npm stopped' : 'npm installed'));
const once = (file, then) => (fs.existsSync(file) ? then() : setTimeout(once, 10, file, then));
once('downloading.txt', () => {
  cp.exec('node cache.cjs waited', (error, stdout) => console.log('waited:', error ? 'failed' : stdout.trim()));
  once('began.txt', () => setTimeout(() => {
    console.log(fs.existsSync('node_modules/.vite/waited') ? 'written meanwhile' : 'it waits');
    npm.kill('SIGTERM');
    npm.kill('SIGKILL');
  }, 300));
});
`,
};

const TARBALL = 'https://registry.npmjs.org/ms/-/ms-2.0.0.tgz';

/** ms from the test's registry; its archive comes once `held` settles. */
export async function holdMs(
  page: Page,
  held: Promise<void>,
): Promise<{ downloading: Promise<void> }> {
  const fixtures = new URL('../../integration/fixtures/registry/', import.meta.url);
  const { dist, ...manifest } = JSON.parse(
    readFileSync(new URL('ms-2.0.0.json', fixtures), 'utf8'),
  );
  const body = readFileSync(new URL('ms-2.0.0.tgz', fixtures));
  let asked!: () => void;
  const downloading = new Promise<void>((resolve) => {
    asked = resolve;
  });
  await page.context().route('**/npm-registry/**', async (route) => {
    if (!route.request().url().endsWith('.tgz'))
      return route.fulfill({
        json: {
          name: 'ms',
          'dist-tags': { latest: '2.0.0' },
          versions: {
            '2.0.0': {
              ...manifest,
              dist: { tarball: TARBALL, integrity: dist.upstreamIntegrity ?? dist.integrity },
            },
          },
        },
      });
    asked();
    await held;
    return route.fulfill({ body });
  });
  return { downloading };
}

/** It installs `many` once `late` looks, and counts on in a file; `late` writes into the tree once that
 * is being placed, and says how far the count went while it stood. */
export const PLACING = {
  'package.json': JSON.stringify({ name: 'app', dependencies: { many: '1.0.0' } }),
  'late.cjs': `
const fs = require('fs');
const count = () => Number(fs.readFileSync('rounds.txt', 'utf8'));
const look = () => {
  if (!fs.existsSync('node_modules/many/f0.js')) return setTimeout(look, 1);
  const before = count();
  fs.writeFileSync('node_modules/cache.json', '{}');
  console.log(count() - before > 5 ? 'the others went on' : 'all stood: ' + (count() - before));
};
fs.writeFileSync('looks.txt', '');
look();
`,
  'app.cjs': `
const fs = require('fs'), cp = require('child_process');
let rounds = 0, running = 2;
const round = () => {
  fs.writeFileSync('rounds.txt', String(++rounds));
  if (running) setTimeout(round, 5);
};
round();
const ended = (error, stdout, stderr) => {
  running--;
  if (error) console.log(stdout + stderr);
  else if (stdout.includes('others') || stdout.includes('stood')) console.log(stdout.trim());
};
cp.exec('node late.cjs', ended);
// Or once late.cjs is over: how it broke is said at the end.
const install = () =>
  fs.existsSync('looks.txt') || running < 2 ? cp.exec('npm install', ended) : setTimeout(install, 10);
install();
`,
};

/** `many`: so many files that placing them takes a while. */
export async function publishMany(page: Page, count = 12_000): Promise<void> {
  // Its script starts a program that writes into the tree other writers wait for.
  const child = "require('fs').writeFileSync('../from-script.txt', 'from a script')";
  const scripts = { postinstall: 'node script.cjs' };
  const manifest = { name: 'many', version: '1.0.0', scripts };
  const files = [
    ['package.json', JSON.stringify(manifest)],
    ['script.cjs', "require('child_process').execFileSync('node', ['child.cjs']);"],
    ['child.cjs', child],
  ];
  for (let n = 0; n < count; n += 1) files.push([`f${n}.js`, `module.exports = ${n};`]);
  const entries = files.flatMap(([name, text]) => {
    const data = new TextEncoder().encode(text);
    const pad = new Uint8Array((512 - (data.length % 512)) % 512);
    return [buildHeader(`package/${name}`, data.length), data, pad];
  });
  const body = gzipSync(concat(...entries, TAR_TRAILER));
  const integrity = `sha512-${createHash('sha512').update(body).digest('base64')}`;
  const tarball = 'https://registry.npmjs.org/many/-/many-1.0.0.tgz';
  const versions = { '1.0.0': { ...manifest, dist: { tarball, integrity } } };
  await page
    .context()
    .route('**/npm-registry/**', (route) =>
      route.request().url().endsWith('.tgz')
        ? route.fulfill({ body })
        : route.fulfill({ json: { name: 'many', 'dist-tags': { latest: '1.0.0' }, versions } }),
    );
}
