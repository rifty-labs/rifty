import { createSandbox } from '@riftydev/sdk';

/** Reads the copied `node-crypto.wasm`: an Ed25519 signature, its value from Node 24.16.0. */
export const packedSignature = `
const { createPrivateKey, sign } = require('node:crypto')
const der = Buffer.from('302e020100300506032b657004220420' + '01'.repeat(32), 'hex')
const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
console.log('packed-ed25519-' + sign(null, Buffer.from('packed'), key).toString('hex').slice(0, 16))
`;
export const SIGNED = 'packed-ed25519-7a89898589ef27d4';

export async function proveCopiedToolchain(workerUrl: string): Promise<void> {
  const sandbox = await createSandbox({
    requireCrossOriginIsolation: false,
    toolchain: { workerUrl },
    vmEngine: 'rewrite',
  });
  try {
    let stdout = '';
    sandbox.runtime.on((event) => {
      if (event.type === 'stdout') stdout += event.chunk;
    });
    const result = await sandbox.runtime.eval(
      `console.log(require('node:vm').runInNewContext('40 + 2'));${packedSignature}; void 0`,
    );
    if (!result.ok || stdout !== `42\n${SIGNED}\n`) {
      throw new Error(
        `Copied worker/compiler closure failed: ${JSON.stringify({ result, stdout })}`,
      );
    }
  } finally {
    sandbox.dispose();
  }
}
