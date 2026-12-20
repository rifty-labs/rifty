import { expect, test } from './fixtures/test.ts';

/**
 * ADR-0621 on a no-COI worker entry composed without `@riftydev/net` (fixture: its child realm). The
 * child links what Vite 7.3.6 links from `node:http` and `node:https`, the builtin lists name them,
 * a function member reads as one function by every way in (Node's `name`; `net.Stream` is
 * `net.Socket`, as in Node), and each use (a call, `new`, a data member's read) throws
 * `NotImplementedError` naming the module, the member and the capability. The
 * stock owner beside it still has `node:http`.
 */
const root = process.cwd().replaceAll('\\', '/');

const parent = `
const http = require('node:http');
console.log('owner', http.STATUS_CODES[200]);
const child = require('node:child_process').fork('./child.mjs', [], { silent: true });
child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
child.on('close', (code) => console.log('child-close', code));
`;
const child = `
import http, { STATUS_CODES, createServer, get } from 'node:http';
import { createServer as createServer$1, get as get$1 } from 'node:https';
import * as ns from 'node:http';
import { builtinModules, createRequire, isBuiltin } from 'node:module';
import { promisify } from 'node:util';
const require = createRequire(import.meta.url);
const net = await import('node:net');
console.log('linked', typeof http, http === require('http'), net.default === require('node:net'));
console.log('read', typeof createServer, createServer.name, get === http.get, ns.get === get,
  get === require('http').get, net.Stream === net.Socket, net.createConnection.name, typeof promisify(get));
console.log('listed', ['net', 'http', 'https'].every((id) => isBuiltin(id) && builtinModules.includes(id)));
for (const use of [
  () => createServer(),
  () => STATUS_CODES[200],
  () => get$1('https://example.invalid/'),
  () => new net.Socket(),
  () => new http.Agent(),
  () => http.Agent.defaultMaxSockets,
  () => require('node:http').globalAgent,
]) {
  try {
    use();
    console.log('no throw');
  } catch (error) {
    console.log(error.name, error.message);
  }
}
`;

const absent = (member: string) => {
  const module = member.slice(0, member.indexOf('.'));
  return `NotImplementedError Not implemented: ${member} (node:${module} is not in this sandbox: add the 'net' capability)`;
};

test('an uncomposed module imports, links by name and throws by name on use', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, parent, child }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl: `/@fs${root}/tests/no-coi/fixtures/no-coi-without-net-worker.ts` },
      });
      try {
        await sandbox.fs.writeFile('/absent/parent.cjs', parent);
        await sandbox.fs.writeFile('/absent/child.mjs', child);
        const done = await sandbox.project({ root: '/absent' }).run('node parent.cjs').completion;
        return { coi: crossOriginIsolated, ...done };
      } finally {
        sandbox.dispose();
      }
    },
    { root, parent, child },
  );
  expect(result.coi).toBe(false);
  expect(result, JSON.stringify(result)).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stderr: '',
  });
  expect(result.stdout.split('\n')).toEqual([
    'owner OK',
    'linked object true true',
    'read function createServer true true true true connect function',
    'listed true',
    absent('http.createServer'),
    absent('http.STATUS_CODES'),
    absent('https.get'),
    absent('net.Socket'),
    absent('http.Agent'),
    absent('http.Agent.defaultMaxSockets'),
    absent('http.globalAgent'),
    'child-close 0',
    '',
  ]);
});
