import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

// Bundle the repository's pinned undici once for both Node and the browser guest.
export function webStreamProgram(): string {
  return buildSync({
    entryPoints: [fileURLToPath(new URL('./web.cjs', import.meta.url))],
    platform: 'node',
    format: 'cjs',
    bundle: true,
    write: false,
    target: 'es2022',
  }).outputFiles[0]!.text;
}
