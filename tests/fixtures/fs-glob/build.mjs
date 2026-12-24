// A package's build script: entry points by pattern, no glob package.
import { globSync } from 'node:fs';
import { glob } from 'node:fs/promises';
import { build } from 'esbuild';

const entryPoints = [];
for await (const file of glob('src/**/*.{ts,tsx}', { exclude: ['**/*.test.ts', '**/internal'] }))
  entryPoints.push(file);
console.log(entryPoints);
await build({
  entryPoints,
  outdir: 'dist',
  bundle: true,
  format: 'esm',
  jsx: 'automatic',
  external: ['react'],
});
for (const file of globSync('dist/**/*.js', { withFileTypes: true }))
  console.log(
    file.name,
    (await import(`${file.parentPath}/${file.name}`.replace(/^dist/, './dist'))).default,
  );
