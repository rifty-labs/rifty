import { copyFile, cp } from 'node:fs/promises';

// dist/index.js in npm, src/index.ts in the workspace.
const source = new URL('../dist/assets/', import.meta.resolve('@riftydev/workbench'));
await cp(source, 'build/public/rifty', { recursive: true });
await copyFile(new URL('sw.js', source), 'build/public/sw.js');
