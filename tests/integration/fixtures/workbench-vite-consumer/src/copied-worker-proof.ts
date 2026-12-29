import { createSandbox } from '@riftydev/sdk';

/**
 * Reads the copied `node-crypto.wasm`, `http-parser.wasm`, `zlib.wasm`, `brotli.wasm`, `amaro.wasm`, `node-glob.js`, `node-assert.js`,
 * `node-comparisons.js`, `node-test.js`, `node-domain.js`, `node-members.js`, `node-sockets.js`, `node-websocket.js`, `module-hooks.js`, `node-source-map.js`, `fs-cp.js` and `node-options.js`: an Ed25519 signature, an HTTP method, deflated and Brotli
 * bytes, stripped types, a glob match, an assertion's message, a deep comparison, a domain, a system error's name, an address, a registration, a mapped line, a copied
 * tree and an option's name, their values from Node 24.16.0.
 */
export const packedFiles = `
const { createPrivateKey, sign } = require('node:crypto')
const der = Buffer.from('302e020100300506032b657004220420' + '01'.repeat(32), 'hex')
const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
console.log('packed-ed25519-' + sign(null, Buffer.from('packed'), key).toString('hex').slice(0, 16))
console.log('packed-http-' + require('_http_common').methods.at(-1))
console.log('packed-deflate-' + require('node:zlib').deflateSync('packed '.repeat(9)).toString('hex'))
console.log('packed-brotli-' + require('node:zlib').brotliCompressSync('packed '.repeat(9)).toString('hex'))
process.emitWarning = () => {}
console.log('packed-types-' + require('node:module').stripTypeScriptTypes('const a: 1 = 1') + ';')
console.log('packed-glob-' + require('node:path').matchesGlob('src/a.ts', '**/*.{js,ts}'))
try { require('node:assert').equal(1, 2) } catch (e) { console.log('packed-assert-' + e.message) }
console.log('packed-deep-' + require('node:util').isDeepStrictEqual(new Map([[{ a: 1 }, 2]]), new Map([[{ a: 1 }, 2]])))
console.log('packed-mock-' + require('node:test').mock.fn(() => 1)())
console.log('packed-domain-' + require('node:domain').create().run(() => 1))
console.log('packed-error-' + require('node:util').getSystemErrorName(-2))
console.log('packed-address-' + require('node:net').SocketAddress.parse('[::1]:81').port)
console.log('packed-hooks-' + typeof require('node:module').registerHooks({ load: (u, c, next) => next(u, c) }).deregister)
const { SourceMap } = require('node:module')
const map = new SourceMap({ version: 3, sources: ['a.ts'], names: [], mappings: 'AAEA' })
console.log('packed-line-' + map.findOrigin(1, 1).lineNumber)
const fs = require('node:fs')
fs.mkdirSync('packed-tree/in', { recursive: true })
fs.writeFileSync('packed-tree/in/a.txt', 'a')
fs.cpSync('packed-tree', 'packed-copy', { recursive: true })
console.log('packed-copy-' + fs.readFileSync('packed-copy/in/a.txt', 'utf8'))
console.log('packed-option-' + process.allowedNodeEnvironmentFlags.has('--no-warnings'))
`;
export const PACKED_FILES =
  'packed-ed25519-7a89898589ef27d4\npacked-http-QUERY\npacked-deflate-789c2b484cce4e4d512820930200e18516c9\npacked-brotli-1b3e00f8053c64a93e574352c43d9140b9bc06\npacked-types-const a    = 1;\npacked-glob-true\npacked-assert-1 == 2\npacked-deep-true\npacked-mock-1\npacked-domain-1\npacked-error-ENOENT\npacked-address-81\npacked-hooks-function\npacked-line-3\npacked-copy-a\npacked-option-true';

export async function proveCopiedToolchain(workerUrl: string): Promise<void> {
  const sandbox = await createSandbox({
    requireCrossOriginIsolation: false,
    toolchain: { workerUrl },
    vmEngine: 'host',
  });
  try {
    let stdout = '';
    sandbox.runtime.on((event) => {
      if (event.type === 'stdout') stdout += event.chunk;
    });
    const result = await sandbox.runtime.eval(
      `console.log(require('node:vm').runInNewContext('40 + 2'));${packedFiles}; void 0`,
    );
    if (!result.ok || stdout !== `42\n${PACKED_FILES}\n`) {
      throw new Error(
        `Copied worker/compiler closure failed: ${JSON.stringify({ result, stdout })}`,
      );
    }
  } finally {
    sandbox.dispose();
  }
}
