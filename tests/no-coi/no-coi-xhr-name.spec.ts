import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';

// ADR-0675 §7: `runtime.eval`, a project command and `runBin` run programs in the embedder's Worker,
// whose global keeps the browser's names. A module that asks for `XMLHttpRequest` by its bare name
// gets Node's answer there: axios took its browser adapter, past the project's own server.

const detect = `const seen = () => typeof XMLHttpRequest;
console.log(seen(), 'undefined' != typeof XMLHttpRequest, String(seen));
try { new XMLHttpRequest(); console.log('made'); } catch { console.log('in Node'); }
`;
/** Where a frame of line 2 says it is, in a module that asks for `name`. */
const place = (name: string) => `const known = typeof ${name};
console.log(known, new Error('at').stack.split('\\n')[1].match(/:\\d+:\\d+/)[0]);
`;
const serve = `const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    res.statusCode = req.url === '/gone' ? 404 : 200;
    res.end(JSON.stringify([req.method, req.url, body, req.headers['user-agent']]));
  });
}).listen(3417);
await new Promise((resolve) => server.on('listening', resolve));
const url = 'http://localhost:3417';
try {
  console.log(axios.getAdapter(axios.defaults.adapter).name);
  console.log((await axios.get(url, { params: { q: 1 } })).data);
  console.log((await axios.post(url + '/p', { a: 1 })).data);
  await axios.get(url + '/gone').catch((error) => console.log(error.code, error.response?.status));
} catch (error) {
  console.log(String(error));
}
await new Promise((resolve) => server.close(resolve));
`;
/** Node 24.16.0's output of both axios programs, on `npm ci` of the lock. */
const AXIOS_IN_NODE = `http
[ 'GET', '/?q=1', '', 'axios/1.16.0' ]
[ 'POST', '/p', '{"a":1}', 'axios/1.16.0' ]
ERR_BAD_REQUEST 404
`;
const files: Readonly<Record<string, string>> = {
  'axios.cjs': `const { createServer } = require('node:http');
const axios = require('axios');
module.exports = (async () => {
${serve}})();
`,
  'axios.mjs': `import { createServer } from 'node:http';
import axios from 'axios';
${serve}`,
  // It takes the name from no module after it.
  'delete.cjs': `if (typeof XMLHttpRequest === 'undefined') console.log(delete XMLHttpRequest);
${detect}`,
  'detect.cjs': detect,
  'strict.cjs': `'use strict'; ${detect}`,
  'detect.mjs': detect,
  'await.mjs': `await null;\n${detect}`,
  'place.cjs': place('XMLHttpRequest'),
  // rifty's own offset of an ES module's lines (compat modules.md) is the same in both.
  'place.mjs': place('XMLHttpRequest'),
  'plain.mjs': place('XMLHttpRequesT'),
  // A package's own binding.
  'own.cjs': `const { XMLHttpRequest } = { XMLHttpRequest: class Own {} };
console.log(typeof XMLHttpRequest, XMLHttpRequest.name);
`,
  // A polyfill, put on the global by its bare name or as a property, is what every module sees.
  'polyfill.cjs': `const read = require('./read.cjs');
if (typeof XMLHttpRequest === 'undefined') globalThis.XMLHttpRequest = class Property {};
console.log(XMLHttpRequest.name, new XMLHttpRequest().constructor.name, read());
XMLHttpRequest = class Bare {};
console.log(XMLHttpRequest.name, globalThis.XMLHttpRequest.name, read());
`,
  'read.cjs': `module.exports = () => typeof XMLHttpRequest === 'undefined' ? 'none' : XMLHttpRequest.name;
`,
};
// The polyfill last: a global one program leaves is the next one's too (compat "Shared realm").
const programs = Object.keys(files).filter((name) => name !== 'read.cjs');
const manifest = JSON.stringify({ name: 'nocoi-axios', dependencies: { axios: '1.16.0' } });

test("a module's bare XMLHttpRequest is Node's in the embedder's Worker, which keeps its own; axios reaches the project's server", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ root, files, programs }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        for (const [name, text] of Object.entries(files))
          await sandbox.fs.writeFile(`/app/${name}`, text);
        await sandbox.toolchain.install({ cwd: '/app', registryUrl: '/npm-registry' });
        let text = '';
        sandbox.runtime.on((event: { type: string; chunk: string }) => {
          if (event.type === 'stdout' || event.type === 'stderr') text += event.chunk;
        });
        const printed = async (run: Promise<unknown>) => {
          text = '';
          const result = await run;
          return { result, text };
        };
        // The host's own code in that Worker.
        const host = () =>
          printed(sandbox.runtime.eval('console.log(typeof XMLHttpRequest, XMLHttpRequest.name)'));
        const before = await host();
        const evaluated = await printed(
          sandbox.runtime.eval("await require('/app/axios.cjs'); void 0"),
        );
        const binPath = '/app/node_modules/.bin/ask';
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../axios.cjs');\n");
        const bin = await printed(sandbox.toolchain.runBin({ cwd: '/app', binPath, args: [] }));
        const commands: string[] = [];
        const project = sandbox.project({ root: '/app' });
        let after = '';
        for (const name of programs) {
          if (name === 'polyfill.cjs') after = (await host()).text;
          const done = await project.run(`node ${name}`).completion;
          commands.push(done.stdout + done.stderr);
        }
        return { before: before.text, after, evaluated, bin, commands };
      } finally {
        sandbox.dispose();
      }
    },
    {
      root: process.cwd().replaceAll('\\', '/'),
      files: {
        ...files,
        'package.json': manifest,
        ...registryLockFile('package-lock.json', 'nocoi-axios'),
      },
      programs,
    },
  );

  const root = mkdtempSync(join(tmpdir(), 'rifty-xhr-name-'));
  let native: string[];
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
    native = programs.map((name) =>
      name.startsWith('axios.')
        ? AXIOS_IN_NODE
        : execFileSync(process.execPath, [name], {
            cwd: root,
            encoding: 'utf8',
            env: { PATH: process.env.PATH }, // without Playwright's FORCE_COLOR
          }),
    );
  } finally {
    rmSync(root, { recursive: true });
  }
  const { evaluated, bin, commands } = seen;
  expect({ eval: evaluated.text, bin: bin.text, commands: commands.slice(0, 2) }).toEqual({
    eval: AXIOS_IN_NODE,
    bin: AXIOS_IN_NODE,
    commands: [AXIOS_IN_NODE, AXIOS_IN_NODE],
  });
  const at = (name: string) => programs.indexOf(name);
  expect(commands[at('place.mjs')]).toBe(commands[at('plain.mjs')]);
  for (const name of ['place.mjs', 'plain.mjs']) commands[at(name)] = native[at(name)] ?? '';
  expect(commands).toEqual(native);
  expect([seen.before, seen.after]).toEqual(Array(2).fill('function XMLHttpRequest\n'));
});

test("a module's bare XMLHttpRequest is Node's on a page that runs programs by `createModuleLoader`", async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async (root) => {
      const { createModuleLoader } = await import(
        `/@fs${root}/packages/runtime-js/src/module-loader/index.ts`
      );
      const { MemoryFsSync } = await import(`/@fs${root}/packages/vfs/src/internal/index.ts`);
      const vfs = new MemoryFsSync();
      vfs.loadFixture({
        '/a.cjs': 'exports.seen = typeof XMLHttpRequest;',
        '/a.mjs': 'export const seen = typeof XMLHttpRequest;',
      });
      const loader = createModuleLoader(vfs);
      return [
        loader.require('/a.cjs', '/').seen,
        (await loader.import('/a.mjs', '/')).seen,
        typeof XMLHttpRequest,
      ];
    },
    process.cwd().replaceAll('\\', '/'),
  );
  expect(seen).toEqual(['undefined', 'undefined', 'function']);
});
