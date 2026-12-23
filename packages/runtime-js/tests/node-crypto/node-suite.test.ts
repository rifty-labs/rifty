/**
 * Node v24.16.0's own `test/parallel/test-crypto-*.js` for keys, signatures, ciphers, password hashing
 * and key generation, each in its own Node process over the product's (swap-crypto.cjs). Fixtures: Node's files, unedited; `test/common` is
 * the one zlib-engine's suite carries.
 */
// The child process loads this; imported here so `vitest --changed` relates this test to it.
import '../../src/builtins/crypto';
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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

describe("Node v24.16.0's test-crypto-*.js over the product", () => {
  const files = readdirSync(dir).sort();
  it('has its 81 files', () => expect(files.length).toBe(81));
  it.concurrent.each(files)('%s', { timeout: 120_000 }, async (file) => {
    const flags =
      /^\/\/ Flags: (.*)$/m.exec(readFileSync(join(dir, file), 'utf8'))?.[1]?.split(' ') ?? [];
    const trace = join(root, `${file}.trace`);
    const env = { ...process.env, NODE_NO_WARNINGS: '1', SWAP_CRYPTO_TRACE: trace };
    const failure = await new Promise((done) => {
      const args = [...flags, '--require', TSX_CJS, '-r', SWAP, join(dir, file)];
      execFile(process.execPath, args, { cwd: root, env }, (error, _out, stderr) =>
        done(error && stderr.slice(-2000)),
      );
    });
    expect(failure).toBeNull();
    expect(existsSync(trace), 'the product was loaded').toBe(true);
  });
});
