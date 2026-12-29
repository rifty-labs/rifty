/**
 * A project of three directories without workspaces: the app depends on the other two by `file:`. One
 * is built by its `prepare`, the other has a command. Nothing comes from a registry.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const json = (value: object) => `${JSON.stringify(value, null, 2)}\n`;
export const LINKED_PROJECT: Readonly<Record<string, string>> = {
  'package.json': json({
    name: 'app',
    version: '1.0.0',
    scripts: { start: 'greet Ada' },
    dependencies: { '@app/core': 'file:packages/core', greet: 'file:packages/greet' },
  }),
  'main.mjs': `import { hello } from '@app/core';
import { createRequire } from 'node:module';
const file = createRequire(import.meta.url).resolve('@app/core');
console.log(hello('main') + ' ' + file.endsWith('packages/core/dist/index.js'));
`,
  'packages/core/package.json': json({
    name: '@app/core',
    version: '1.0.0',
    main: 'dist/index.js',
    scripts: { prepare: 'node build.js' },
  }),
  'packages/core/build.js': `const fs = require('fs');
fs.mkdirSync('dist', { recursive: true });
fs.copyFileSync('src.js', 'dist/index.js');
`,
  'packages/core/src.js': "exports.hello = (name) => 'Hello, ' + name;\n",
  'packages/greet/package.json': json({
    name: 'greet',
    version: '1.0.0',
    bin: 'cli.js',
    dependencies: { '@app/core': 'file:../core' },
  }),
  'packages/greet/cli.js': `#!/usr/bin/env node
console.log(require('@app/core').hello(process.argv[2]));
`,
};
/** After `npm install`; what the last two print needs no other one. */
export const LINKED_LINES = [
  'node main.mjs',
  'npx greet Bob',
  'npm run --silent start',
  'echo "exports.hello = (name) => \'Edited, \' + name;" > packages/core/dist/index.js',
  'node main.mjs',
] as const;

export function linkedOnNode(): readonly string[] {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-npm-linked-'));
  try {
    for (const [path, text] of Object.entries(LINKED_PROJECT)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
    }
    const run = (line: string) => execFileSync('/bin/sh', ['-c', line], { cwd }).toString();
    run('npm install --no-audit --no-fund');
    return LINKED_LINES.map(run);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
