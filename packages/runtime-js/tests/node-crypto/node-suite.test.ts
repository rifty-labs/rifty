/**
 * Node v24.16.0's own `test/parallel/test-crypto-*.js` for keys, signatures, ciphers, password hashing
 * and key generation, each in its own Node process over the product's (swap-crypto.cjs). Fixtures: Node's files, unedited; `test/common` is
 * the one zlib-engine's suite carries.
 */
// The child process loads this; imported here so `vitest --changed` relates this test to it.
import '../../src/builtins/crypto';
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const TSX_CJS = createRequire(import.meta.url).resolve('tsx/cjs');
const SWAP = fileURLToPath(new URL('./swap-crypto.cjs', import.meta.url));
const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
// Outside the repo: runtime-js's `"type": "module"` would make Node's CJS tests ESM.
const root = mkdtempSync(join(tmpdir(), 'node-crypto-suite-'));
cpSync(join(FIXTURES, 'zlib-engine/node/test/common'), join(root, 'test/common'), {
  recursive: true,
});
cpSync(join(FIXTURES, 'node-crypto/test'), join(root, 'test'), { recursive: true });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const dir = join(root, 'test/parallel');

/** What the run left in SWAP_CRYPTO_TRACE; `seed`: over recorded random numbers. */
async function run(file: string, name: string, seed?: string): Promise<string> {
  const flags = /^\/\/ Flags: (.*)$/m.exec(readFileSync(file, 'utf8'))?.[1]?.split(' ') ?? [];
  const trace = join(root, `${name}.trace`);
  const env = { ...process.env, NODE_NO_WARNINGS: '1', SWAP_CRYPTO_TRACE: trace };
  if (seed !== undefined) Object.assign(env, { SWAP_CRYPTO_SEED: seed });
  const failure = await new Promise((done) => {
    const args = [...flags, '--require', TSX_CJS, '-r', SWAP, file];
    execFile(process.execPath, args, { cwd: root, env }, (error, _out, stderr) =>
      done(error && stderr.slice(-2000)),
    );
  });
  expect(failure).toBeNull();
  return readFileSync(trace, 'utf8');
}

/**
 * They search for 1024-bit safe primes and 2048-bit DSA parameters: as many steps as the random numbers
 * give, 29 to over 120 s for the longest on CI's runners (issue #1388). OpenSSL runs as it is, on
 * recorded numbers; the seed is a short search. The same searches on the OS's: `os-random.cjs`.
 */
const SEED = '2';
const SEARCHES = new Set(
  [
    'dh',
    'dh-constructor',
    'dh-generate-keys',
    'dh-odd-key',
    'keygen-async-dsa',
    'keygen-async-dsa-key-object',
    'keygen-bit-length',
  ].map((name) => `test-crypto-${name}.js`),
);

describe("Node v24.16.0's test-crypto-*.js over the product", () => {
  const files = readdirSync(dir).sort();
  it('has its 81 files', () => expect(files.length).toBe(81));
  it.concurrent.each(files)('%s', { timeout: 120_000 }, async (file) => {
    const seed = SEARCHES.has(file) ? SEED : undefined;
    const trace = await run(join(dir, file), file, seed);
    // The product was loaded; a search read the recorded numbers and not the OS's.
    expect(trace).toMatch(seed === undefined ? /^loaded 0$/ : /^loaded [1-9]/);
  });
  it('has every file named to run on recorded numbers', () =>
    expect(files).toEqual(expect.arrayContaining([...SEARCHES])));
  it.concurrent('finds primes on the OS’s random numbers', { timeout: 120_000 }, async () => {
    const file = fileURLToPath(new URL('./os-random.cjs', import.meta.url));
    expect(await run(file, 'os-random')).toBe('loaded 0');
  });
});
