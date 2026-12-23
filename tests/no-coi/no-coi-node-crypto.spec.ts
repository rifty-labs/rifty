import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { type Page, expect, test } from './fixtures/test.ts';

/**
 * node:crypto beyond hashes comes from `node-crypto.wasm`, read by the first call that needs
 * it (ADR-0630): on the headerless host, in its owner realm and in a child, as real Node; a
 * program that only hashes reads nothing; a file the host does not serve fails that call by URL.
 */
const root = process.cwd().replaceAll('\\', '/');
const KEYS = `${root}/packages/runtime-js/tests/fixtures/node-crypto/test/fixtures/keys`;
const ASSET = '**/node-crypto.wasm';
// Playwright shows and routes a worker's requests on Chromium only.
const ROUTE_ONLY_CHROMIUM = 'route() does not see worker requests on this engine';

const files = {
  'rsa.pem': readFileSync(`${KEYS}/rsa_private_2048.pem`, 'utf8'),
  'ec.pem': readFileSync(`${KEYS}/ec_p256_private.pem`, 'utf8'),
  'sign.cjs': `
const crypto = require('node:crypto');
const fs = require('node:fs');
const data = Buffer.from('payload');
const rsa = crypto.createPrivateKey(fs.readFileSync('rsa.pem'));
const ec = crypto.createPrivateKey(fs.readFileSync('ec.pem'));
const signature = crypto.sign('sha256', data, rsa);
console.log(signature.toString('base64'), crypto.verify('sha256', data, crypto.createPublicKey(rsa), signature));
console.log(ec.export({ type: 'pkcs8', format: 'pem' }), crypto.verify('sha256', data, crypto.createPublicKey(ec), crypto.sign('sha256', data, ec)));
crypto.sign('sha512', data, rsa, (error, signed) => console.log(error, signed.toString('hex')));
`,
  'seal.cjs': `
const crypto = require('node:crypto');
const key = crypto.scryptSync('correct horse', 'salt', 32);
const cipher = crypto.createCipheriv('aes-256-gcm', key, Buffer.alloc(12));
const sealed = Buffer.concat([cipher.update('card'), cipher.final()]);
const open = (tag) => { const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.alloc(12)); d.setAuthTag(tag); return d.update(sealed, undefined, 'utf8') + d.final('utf8'); };
console.log(sealed.toString('hex'), open(cipher.getAuthTag()));
try { open(Buffer.alloc(16)); } catch (error) { console.log(error.message); }
crypto.pbkdf2('pw', 'salt', 1000, 32, 'sha256', (error, key) => {
  console.log(error, key.toString('hex'));
  crypto.generateKeyPair('ec', { namedCurve: 'P-256' }, (error, publicKey, privateKey) =>
    console.log(error, crypto.verify('sha256', key, publicKey, crypto.sign('sha256', key, privateKey))));
});
`,
  'agree.cjs': `
const crypto = require('node:crypto');
const { Readable, pipeline } = require('node:stream');
const [a, b] = [crypto.createECDH('prime256v1'), crypto.createECDH('prime256v1')];
a.generateKeys(); b.generateKeys();
console.log(a.computeSecret(b.getPublicKey()).equals(b.computeSecret(a.getPublicKey())));
const rsa = require('node:fs').readFileSync('rsa.pem');
console.log(crypto.privateDecrypt(rsa, crypto.publicEncrypt(crypto.createPublicKey(rsa), Buffer.from('data key'))).toString());
console.log(crypto.createHash('sha3-256').update('a').digest('hex'), crypto.createHash('RSA-SHA256').update('a').digest('hex'));
const ripemd = crypto.createHash('ripemd160');
pipeline(Readable.from(['a', 'b']), ripemd, (error) => console.log(error, ripemd.digest('hex')));
`,
  'parent.cjs': `
const child = require('node:child_process').fork('./sign.cjs', [], { silent: true });
child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
child.on('close', (code) => console.log('child-close', code));
`,
  'hash.cjs': `
const crypto = require('node:crypto');
const { createSign, KeyObject, scrypt, createECDH } = crypto;
console.log(typeof createSign, typeof KeyObject, typeof scrypt, typeof createECDH);
console.log(crypto.getCiphers().includes('aes-256-gcm'), crypto.getCurves().join(), crypto.getHashes().join());
console.log(crypto.createHash('sha256').update('a').digest('hex'));
console.log(crypto.createHmac('sha256', 'k').update('a').digest('hex'));
try { crypto.createHmac('sha256', process.env.NOT_SET); } catch (error) { console.log(error.code, error.message); }
console.log(crypto.timingSafeEqual(crypto.randomBytes(4), crypto.randomBytes(5).subarray(1)));
require('node:fs').createReadStream('rsa.pem').pipe(crypto.createHash('sha256').setEncoding('hex')).on('data', console.log);
`,
  'missing.cjs': `
const { sign, createHash } = require('node:crypto');
try { sign('sha256', Buffer.from('a'), require('node:fs').readFileSync('rsa.pem')); } catch (error) { console.log(error.message); }
console.log(createHash('sha256').update('a').digest('hex').length);
`,
};

async function nodeStdout(name: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-no-coi-crypto-'));
  try {
    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
    const env = { ...process.env, FORCE_COLOR: '0' };
    return (await promisify(execFile)(process.execPath, [name], { cwd: dir, env })).stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function openSandbox(page: Page): Promise<string[]> {
  const requests: string[] = [];
  page.context().on('request', (request) => {
    if (request.url().endsWith('/node-crypto.wasm')) requests.push(request.url());
  });
  await page.goto('/no-coi-harness.html');
  await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      Reflect.set(globalThis, 'cryptoSandbox', sandbox);
      for (const [name, source] of Object.entries(files))
        await sandbox.fs.writeFile(`/app/${name}`, source);
    },
    { root, files },
  );
  return requests;
}

const run = (page: Page, command: string) =>
  page.evaluate(
    (command) =>
      Reflect.get(globalThis, 'cryptoSandbox').project({ root: '/app' }).run(command).completion,
    command,
  );

test.afterEach(({ page }) =>
  page.evaluate(() => Reflect.get(globalThis, 'cryptoSandbox')?.dispose()),
);

test('a program and its child sign, verify, hash passwords, encrypt and agree on keys as Node; hashing alone reads no file', async ({
  page,
  browserName,
}) => {
  const requests = await openSandbox(page);
  expect(await run(page, 'node hash.cjs')).toMatchObject({
    exitCode: 0,
    stdout: await nodeStdout('hash.cjs'),
  });
  expect(requests).toEqual([]);
  const signed = await nodeStdout('sign.cjs');
  expect(await run(page, 'node sign.cjs')).toMatchObject({ exitCode: 0, stdout: signed });
  if (browserName === 'chromium') expect(requests.length).toBe(1);
  expect(await run(page, 'node seal.cjs')).toMatchObject({
    exitCode: 0,
    stdout: await nodeStdout('seal.cjs'),
  });
  expect(await run(page, 'node agree.cjs')).toMatchObject({
    exitCode: 0,
    stdout: await nodeStdout('agree.cjs'),
  });
  expect(await run(page, 'node parent.cjs')).toMatchObject({
    exitCode: 0,
    stdout: `${signed}child-close 0\n`,
  });
});

test('a file the host does not serve fails the call by its URL; the next program reads again', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', ROUTE_ONLY_CHROMIUM);
  await page.context().route(ASSET, (route) => route.fulfill({ status: 404, body: 'none' }));
  await openSandbox(page);
  const missing = await run(page, 'node missing.cjs');
  expect(missing).toMatchObject({ exitCode: 0 });
  expect(missing.stdout).toMatch(
    /^rifty: node:crypto could not load node-crypto\.wasm \(http:\S+\/node-crypto\.wasm\): HTTP 404\. .*\n64\n$/u,
  );
  await page.context().unroute(ASSET);
  expect(await run(page, 'node sign.cjs')).toMatchObject({
    exitCode: 0,
    stdout: await nodeStdout('sign.cjs'),
  });
});
