import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { build } from 'esbuild';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { siblingsNamedByContent } from '../../apps/playground/build/workbench-workers-plugin.ts';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'worker-siblings-'));
  mkdirSync(join(root, 'generated'));
  writeFileSync(
    join(root, 'generated/asset-url.ts'),
    `export const url = (): string => new URL('./zlib.wasm', import.meta.url).href;`,
  );
  writeFileSync(join(root, 'worker.ts'), `import { url } from './generated/asset-url.ts'; url();`);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The worker over a `zlib.wasm` of `content`: its own name, the name it asks for, the files served. */
async function worker(content: string) {
  const file = join(root, 'zlib.wasm');
  writeFileSync(file, content);
  const siblings = new Map<string, Uint8Array>();
  const sources = { 'zlib.wasm': file } as Parameters<typeof siblingsNamedByContent>[0];
  const { outputFiles } = await build({
    entryPoints: [join(root, 'worker.ts')],
    outdir: root,
    entryNames: '[name]-[hash]',
    bundle: true,
    format: 'esm',
    write: false,
    plugins: [siblingsNamedByContent(sources, siblings)],
  });
  const [output] = outputFiles;
  return {
    name: basename(output?.path ?? ''),
    asks: /new URL\("\.\/([^"]+)"/u.exec(output?.text ?? '')?.[1],
    served: [...siblings].map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]),
  };
}

it('a file beside the workers has another name when its content changes, and so has the worker', async () => {
  const one = await worker('one');
  expect(one.asks).toMatch(/^zlib-[\w-]{8}\.wasm$/u);
  expect(one.served).toEqual([[one.asks, 'one']]);

  const two = await worker('two');
  expect(two.served).toEqual([[two.asks, 'two']]);
  expect(two.asks).not.toBe(one.asks);
  expect(two.name).not.toBe(one.name);

  expect(await worker('one')).toEqual(one);
});
