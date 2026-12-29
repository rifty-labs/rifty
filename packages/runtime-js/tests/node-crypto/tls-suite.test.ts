/**
 * Node v24.16.0's own `test/parallel/test-tls-*.js`, unedited, each in a Node process whose OpenSSL, `crypto`,
 * `tls_wrap` and `js_stream` are the product's `node-crypto.wasm` (swap-tls.cjs); Node's JavaScript over them.
 * rifty's `node:tls` over rifty's sockets: parity `tls/*`, `tests/browser-unit/tls.spec.ts`.
 */
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
// Outside the repo: runtime-js's `"type": "module"` would make Node's CJS tests ESM.
const root = mkdtempSync(join(tmpdir(), 'node-tls-suite-'));
for (const from of ['zlib-engine/node/test/common', 'node-crypto/test', 'node-tls/test'])
  cpSync(here(`../fixtures/${from}`), join(root, from.replace(/^.*(?=test)/, '')), {
    recursive: true,
  });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const swap = join(root, 'swap.cjs');
beforeAll(() =>
  build({
    entryPoints: [here('./swap-tls.cjs')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['internal/*'],
    logLevel: 'error',
    outfile: swap,
  }),
);

/** The end of what it wrote to stderr, where it failed. */
const run = (args: string[], env: Record<string, string> = {}): Promise<string | null> =>
  new Promise((done) => {
    const options = {
      cwd: root,
      timeout: 60_000,
      env: {
        ...process.env,
        NODE_OPTIONS: '',
        NODE_TEST_KNOWN_GLOBALS: '0',
        SWAP_TLS_WASM: here('../../src/node-crypto/generated/node-crypto.wasm'),
        ...env,
      },
    };
    execFile(process.execPath, args, options, (error, _out, stderr) =>
      done(error && (stderr.slice(-3000) || String(error))),
    );
  });

const NO_ROOTS = 'no certificates of the world’s authorities in the file; `tls` refuses by name';
/** What fails, and why. */
const FAILS: Record<string, string> = {
  'env-bad-extra-ca': NO_ROOTS,
  'env-extra-ca': NO_ROOTS,
  'env-extra-ca-with-options': NO_ROOTS,
  'get-ca-certificates-bundled': NO_ROOTS,
  'get-ca-certificates-default': NO_ROOTS,
  'root-certificates': NO_ROOTS,
  'enable-trace': 'OpenSSL without its trace; `tls` refuses by name',
  'error-stack': 'an OpenSSL engine is a shared library: another reason for the same refusal',
  'onread-static-buffer': '`onread` with a buffer of one’s own; `net` refuses by name',
  'fast-writing': 'the harness: a write of the system’s ends in its call, its stand-in’s in a turn',
  'client-getephemeralkeyinfo': 'the harness: `KeyObjectHandle` is in Node’s snapshot',
};

describe("Node v24.16.0's test-tls-*.js over the product's OpenSSL and C++", () => {
  const dir = join(root, 'test/parallel');
  const files = readdirSync(dir).filter((file) => file.startsWith('test-tls-'));
  it('has its 212 files', () => expect(files.length).toBe(212));
  // One process at a time: five at once took the cores of the files beside this one (a type check of
  // the landing: 6 s, then over its 20).
  it.each(files)('%s', { timeout: 90_000 }, async (file) => {
    const path = join(dir, file);
    const flags = /^\/\/ Flags: (.*)$/m.exec(readFileSync(path, 'utf8'))?.[1]?.split(' ') ?? [];
    const args = [...new Set([...flags, '--expose-internals']), '-r', swap, path];
    const env = { TEST_THREAD_ID: String(files.indexOf(file)), NODE_TEST_DIR: root };
    const failure = await run(args, env);
    if (FAILS[file.slice('test-tls-'.length, -'.js'.length)]) expect(failure).not.toBeNull();
    else expect(failure).toBeNull();
  });
});

it(
  'a connection, its context and certificate go once nothing holds them, and stay while something does; 1000 handshakes add no memory',
  {
    timeout: 90_000,
  },
  async () => {
    const args = ['--expose-gc', '--expose-internals', '-r', swap, here('./tls-lifetimes.cjs')];
    expect(await run(args)).toBeNull();
  },
);
