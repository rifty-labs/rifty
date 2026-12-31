import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it, vi } from 'vitest';
import { minifyPageScript, minifyPageScripts } from '../../tools/publishing/minify-page-script.mjs';

// The bridge's own suite again, over the text that ships: net's module as the build loads it.
vi.mock('../../packages/net/src/ws/browser-client-script.ts', async () => {
  const { outputFiles } = await build({
    entryPoints: [
      fileURLToPath(new URL('../../packages/net/src/ws/browser-client-script.ts', import.meta.url)),
    ],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    plugins: [minifyPageScript],
  });
  const code = outputFiles[0]?.contents ?? new Uint8Array();
  return await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
});
await import('../../packages/net/src/ws/browser-client-script.test.ts');
const { webSocketBridgeClientScript } = await import(
  '../../packages/net/src/ws/browser-client-script.ts'
);

it('ships without comments, indentation and long local names', () => {
  const text = webSocketBridgeClientScript({ previewPort: 5173 });
  expect(text.split('\n').length).toBeLessThan(5);
  // 12 000 until it went into the documents a page makes too (ADR-0189 §7): 1 100 more. The globals it
  // takes as properties, and its word on a Worker that replaced one: 400 more (ADR-0189 §Corrections).
  expect(text.length).toBeLessThan(13_900);
});

it('keeps a script it is given: escapes, and each value once', async () => {
  const source = await readFile(
    fileURLToPath(new URL('../../packages/net/src/ws/browser-client-script.ts', import.meta.url)),
    'utf8',
  );
  const values = (text: string): string[] => text.match(/\$\{[^}]+\}/gu) ?? [];
  expect(values(await minifyPageScripts(source, 'bridge.ts'))).toEqual(values(source));

  const filler = `/* ${'x'.repeat(1024)} */`;
  const script = `const value = 1; const text = \`${filler}
    globalThis.answer = [\\\`\\\${1 + 1}\\\`, /^\\\\d$/.test('5'), '\\\\n', \${value}]; // end\`;`;
  const run = new Function(`${await minifyPageScripts(script, 'script.ts')} return text;`);
  expect(run()).toBe('globalThis.answer=[`${1+1}`,/^\\d$/.test("5"),"\\n",1];');

  const dropped = `const text = \`${filler} // \${value}\n\`;`;
  await expect(minifyPageScripts(dropped, 'script.ts')).rejects.toThrow(
    '${value} is not one value',
  );
  const tagged = `const text = String.raw\`${filler} /\\d/;\`;`;
  await expect(minifyPageScripts(tagged, 'script.ts')).rejects.toThrow('has a tag');
});
