import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { expect, test } from './fixtures/test.ts';

/**
 * ADR-0616/0621 on a no-COI worker entry composed without the zlib group (fixture: its child realm).
 * A program that imports `node:zlib` and never uses it runs as on Node; a function member reads,
 * links by name and namespace and goes through `util.promisify` as Node's (Vite's load); each use
 * (a call, `new`, a data member's read) throws `NotImplementedError` naming the member and the
 * 'zlib' capability, Node's web compression classes included; what rifty runs without the guest asking for zlib (stdio, streams, fetch of a gzip body
 * the browser decodes) gives Node's output. `same|` rows: live Node is the oracle.
 */
const root = process.cwd().replaceAll('\\', '/');
const TEXT = 'hello zlib-less world';
const CODED = gzipSync(TEXT);

/** The browser's fetch reaches a loopback address through rifty's port registry, not the network. */
function hostAddress(): string {
  for (const list of Object.values(networkInterfaces())) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal) return info.address;
    }
  }
  throw new Error('no non-loopback IPv4 interface');
}

const parent = `
const child = require('node:child_process').fork('./child.mjs', [process.argv[2]], { silent: true });
child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
child.on('close', (code) => console.log('same|child-close', code));
`;
const child = `
import zlib, { gzip, createGzip, constants } from 'node:zlib';
import * as ns from 'node:zlib';
import { builtinModules, createRequire, isBuiltin } from 'node:module';
import { Readable, Writable, pipeline } from 'node:stream';
import { promisify } from 'node:util';
const require = createRequire(import.meta.url);
console.log('same|imported', typeof zlib, zlib === require('zlib'), zlib === require('node:zlib'));
const compress = promisify(gzip);
console.log('same|function', typeof gzip, gzip.name, gzip.length, gzip === zlib.gzip, gzip === ns.gzip,
  gzip === require('zlib').gzip, typeof compress, compress.name, compress.length);
console.log('same|class', typeof zlib.Gzip, zlib.Gzip.name, zlib.Gzip.length, Reflect.ownKeys(zlib.Gzip).join(),
  ({}) instanceof zlib.Gzip, JSON.stringify(Object.getOwnPropertyDescriptor(zlib, 'createGzip')));
console.log('same|listed', isBuiltin('zlib'), isBuiltin('node:zlib'), builtinModules.includes('zlib'));
console.log('same|names', Object.keys(zlib).length, Object.getOwnPropertyNames(zlib).length);
const web = require('node:stream/web');
for (const use of [
  () => gzip('x', () => {}),
  () => compress('x'),
  () => new zlib.Gzip(),
  () => class extends zlib.Gzip {},
  () => zlib.gzipSync('x'),
  () => createGzip(),
  () => constants.Z_OK,
  () => zlib.Z_NO_FLUSH,
  () => new CompressionStream('gzip'),
  () => new DecompressionStream('gzip'),
  () => new web.CompressionStream('deflate'),
]) {
  try {
    await use();
    console.log('use|no throw');
  } catch (error) {
    console.log('use|' + error.name + ' ' + error.message);
  }
}
const seen = [];
await new Promise((resolve, reject) => pipeline(
  Readable.from(['a', 'b']),
  new Writable({ write(chunk, _, done) { seen.push(String(chunk)); done(); } }),
  (error) => (error ? reject(error) : resolve()),
));
console.log('same|streams', seen.join(''), typeof web.ReadableStream, web.TextDecoderStream === TextDecoderStream);
const response = await fetch(process.argv[2]);
console.log('same|fetch', response.status, await response.text());
`;

const absent = (member: string) =>
  `use|NotImplementedError Not implemented: ${member} (node:zlib is not in this sandbox: add the 'zlib' capability)`;
const rows = (stdout: string, kind: string) =>
  stdout.split('\n').filter((line) => line.startsWith(`${kind}|`));

test('a program imports node:zlib without it, each use throws by name, the rest runs as on Node', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const server = createServer((_req, res) => {
    res.writeHead(200, {
      'access-control-allow-origin': '*',
      'content-encoding': 'gzip',
      'content-length': CODED.length,
    });
    res.end(CODED);
  });
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('server has no port');
  const url = `http://${hostAddress()}:${address.port}/coded`;
  const dir = mkdtempSync(join(tmpdir(), 'rifty-zlib-oracle-'));
  try {
    writeFileSync(join(dir, 'parent.cjs'), parent);
    writeFileSync(join(dir, 'child.mjs'), child);
    // Async: the oracle's fetch needs this process's event loop to serve it.
    const node = await promisify(execFile)(process.execPath, ['parent.cjs', url], {
      cwd: dir,
      env: { ...process.env, FORCE_COLOR: '0' },
    });
    expect(node.stderr).toBe('');
    await page.goto('/no-coi-harness.html');
    const result = await page.evaluate(
      async ({ root, parent, child, url }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/tests/no-coi/fixtures/no-coi-without-zlib-worker.ts`,
          },
        });
        try {
          await sandbox.fs.writeFile('/absent/parent.cjs', parent);
          await sandbox.fs.writeFile('/absent/child.mjs', child);
          const done = await sandbox.project({ root: '/absent' }).run(`node parent.cjs ${url}`)
            .completion;
          return { coi: crossOriginIsolated, ...done };
        } finally {
          sandbox.dispose();
        }
      },
      { root, parent, child, url },
    );
    expect(result.coi).toBe(false);
    expect(result, JSON.stringify(result)).toMatchObject({
      status: 'exited',
      exitCode: 0,
      stderr: '',
    });
    expect(rows(result.stdout, 'same')).toEqual(rows(node.stdout, 'same'));
    expect(rows(result.stdout, 'same')).toContain(`same|fetch 200 ${TEXT}`);
    expect(rows(node.stdout, 'use')).toEqual(Array(11).fill('use|no throw'));
    expect(rows(result.stdout, 'use')).toEqual([
      absent('zlib.gzip'),
      absent('zlib.gzip'),
      absent('zlib.Gzip'),
      absent('zlib.Gzip.prototype'),
      absent('zlib.gzipSync'),
      absent('zlib.createGzip'),
      absent('zlib.constants'),
      absent('zlib.Z_NO_FLUSH'),
      // Node's web classes are the realm's globals and `node:stream/web`'s (ADR-0613).
      absent('zlib.createGzip'),
      absent('zlib.createGunzip'),
      absent('zlib.createDeflate'),
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
