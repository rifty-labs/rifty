import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/u, '');

// A program keeps each package.json it asked for, and that none was there (Node; parity
// `package-json-memory`), and each `runtime.eval` is a program: it reads them as they are now.
test('a package.json created, removed or changed is so for the next runtime.eval', async ({
  page,
}) => {
  await page.goto('/unit-harness.html');
  const seen = await page.evaluate(
    async ({ root }) => {
      const { spawnRuntime } = await import(`/@fs${root}/packages/runtime-js/src/index.ts`);
      const runtime = spawnRuntime({
        workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
      });
      try {
        let out = '';
        runtime.on((event: { type: string; chunk: string }) => {
          if (event.type === 'stdout') out += event.chunk;
        });
        const run = async (code: string) => {
          out = '';
          const result = await runtime.eval(`{ ${code} }`);
          return result.ok ? out.trim() : JSON.stringify(result.error);
        };
        const ask = (name: string) =>
          `let got; try { got = require('${name}'); } catch (e) { got = e.code; } console.log(got);`;
        const install = (name: string) => `const fs = require('fs');
          fs.mkdirSync('/node_modules/${name}', { recursive: true });
          fs.writeFileSync('/node_modules/${name}/package.json', '{"main":"main.js"}');
          fs.writeFileSync('/node_modules/${name}/main.js', 'module.exports = "${name}"');`;
        await run("require('fs').mkdirSync('/node_modules')");
        const absent = [await run(ask('by-eval')), await run(ask('by-host'))];
        await run(install('by-eval'));
        await runtime.fs.mkdir('/node_modules/by-host');
        await runtime.fs.writeFile('/node_modules/by-host/package.json', '{"main":"main.js"}');
        await runtime.fs.writeFile('/node_modules/by-host/main.js', 'module.exports = "by-host"');
        const installed = [await run(ask('by-eval')), await run(ask('by-host'))];
        const within = await run(`${ask('within')} ${install('within')} { ${ask('within')} }`);
        const after = await run(ask('within'));
        const type = (name: string) => `/typed/${name}.js`;
        const text = 'globalThis.typedKind = typeof module;';
        await run(`const fs = require('fs'); fs.mkdirSync('/typed');
          for (const n of ['a', 'b', 'c', 'd']) fs.writeFileSync('/typed/' + n + '.js', '${text}');
          fs.writeFileSync('/typed/package.json', '{"type":"module"}');`);
        const kind = (name: string) =>
          `require('${type(name)}'); console.log(globalThis.typedKind);`;
        const types = [await run(kind('a'))];
        const edit = (code: string) => run(`const fs = require('fs'); ${code}`);
        await edit(`fs.writeFileSync('/typed/package.json', '{"type":"commonjs"}')`);
        types.push(await run(kind('b')));
        await edit(`fs.writeFileSync('/typed/package.json', '{"type":"module"}')`);
        types.push(await run(kind('c')));
        await edit(`fs.rmSync('/typed/package.json')`);
        types.push(await run(kind('d')));
        return { absent, installed, within, after, types };
      } finally {
        runtime.dispose();
      }
    },
    { root: repoRoot },
  );
  expect(seen).toEqual({
    absent: ['MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'],
    installed: ['by-eval', 'by-host'],
    within: 'MODULE_NOT_FOUND\nMODULE_NOT_FOUND',
    after: 'within',
    types: ['undefined', 'object', 'undefined', 'object'],
  });
});
