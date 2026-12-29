/**
 * A project whose tools need the WebAssembly build that their packages declare and do not list: knip
 * parses with `oxc-parser`, argon2 is `@node-rs`'s. Installed from npm's own lock, which has neither.
 */
import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';

export const wasmBindingFiles = (): Record<string, string> => ({
  'package.json': readFileSync(
    new URL('../registry-locks/bu-wasm-bindings/package.json', import.meta.url),
    'utf8',
  ),
  ...registryLockFile('package-lock.json', 'bu-wasm-bindings'),
  'tsconfig.json': '{ "compilerOptions": { "module": "nodenext", "strict": true } }\n',
  'index.ts': "import { a } from './a';\nconsole.log(a);\n",
  'a.ts': 'export const a = 1;\nexport const unusedExport = 2;\n',
  'orphan.ts': 'export const z = 1;\n',
  'hash.js': `import argon2 from '@node-rs/argon2';
const salt = Buffer.alloc(16, 1);
const hash = argon2.hashSync('pw', { salt });
console.log(hash, argon2.verifySync(hash, 'pw'), argon2.verifySync(hash, 'no'));
if (process.argv[2] === 'async') {
  console.log((await argon2.hash('pw', { salt })) === hash, await argon2.verify(hash, 'pw'));
}
`,
});

/** The lock last: an install adds nothing to it. */
export const WASM_BINDING_LINES = ['npx knip', 'node hash.js', 'cat package-lock.json'] as const;
