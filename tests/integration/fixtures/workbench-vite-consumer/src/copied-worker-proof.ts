import { createSandbox } from '@riftydev/sdk';

/**
 * Reads the copied `node-crypto.wasm`, `zlib.wasm`, `brotli.wasm`, `amaro.wasm`, `node-glob.js`, `node-domain.js`,
 * `module-hooks.js`, `node-source-map.js`, `v8-serdes.js` and `fs-cp.js`: an Ed25519 signature, deflated and Brotli
 * bytes, stripped types, a glob match, a domain, a registration, a mapped line, a serialized value and a
 * copied tree, their values from Node 24.16.0.
 */
export const packedFiles = `
const { createPrivateKey, sign } = require('node:crypto')
const der = Buffer.from('302e020100300506032b657004220420' + '01'.repeat(32), 'hex')
const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
console.log('packed-ed25519-' + sign(null, Buffer.from('packed'), key).toString('hex').slice(0, 16))
console.log('packed-deflate-' + require('node:zlib').deflateSync('packed '.repeat(9)).toString('hex'))
console.log('packed-brotli-' + require('node:zlib').brotliCompressSync('packed '.repeat(9)).toString('hex'))
process.emitWarning = () => {}
console.log('packed-types-' + require('node:module').stripTypeScriptTypes('const a: 1 = 1') + ';')
console.log('packed-glob-' + require('node:path').matchesGlob('src/a.ts', '**/*.{js,ts}'))
console.log('packed-domain-' + require('node:domain').create().run(() => 1))
console.log('packed-hooks-' + typeof require('node:module').registerHooks({ load: (u, c, next) => next(u, c) }).deregister)
const { SourceMap } = require('node:module')
const map = new SourceMap({ version: 3, sources: ['a.ts'], names: [], mappings: 'AAEA' })
console.log('packed-line-' + map.findOrigin(1, 1).lineNumber)
console.log('packed-value-' + require('node:v8').serialize(new Map([[1, 'a']])).toString('hex'))
const fs = require('node:fs')
// Absolute: the SDK's first cwd is not made yet, and Node's recursive mkdir of 'a/b' never ends in a cwd that is gone.
const at = process.cwd() + '/packed-'
fs.mkdirSync(at + 'tree/in', { recursive: true })
fs.writeFileSync(at + 'tree/in/a.txt', 'a')
fs.cpSync(at + 'tree', at + 'copy', { recursive: true })
console.log('packed-copy-' + fs.readFileSync(at + 'copy/in/a.txt', 'utf8'))
`;
export const PACKED_FILES =
  'packed-ed25519-7a89898589ef27d4\npacked-deflate-789c2b484cce4e4d512820930200e18516c9\npacked-brotli-1b3e00f8053c64a93e574352c43d9140b9bc06\npacked-types-const a    = 1;\npacked-glob-true\npacked-domain-1\npacked-hooks-function\npacked-line-3\npacked-value-ff0f3b49022201613a02\npacked-copy-a';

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
