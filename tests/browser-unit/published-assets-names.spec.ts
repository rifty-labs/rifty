import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { servePublishedAssets } from './fixtures/published-assets.ts';

// Names a program reads off rifty's builtins, and one value rifty derives from a name
// (`err.syscall` = `fn.name`): an identifier minifier renames all of them (`Stats` → `In`,
// `at Immediate.` → `at _l.`, `EBADF OD`). A bundler that keeps identifiers still renames a class that
// names itself in its body (`_Socket`) or meets another of its name (`ClientRequest2`).
const program = `const fs = require('node:fs');
// A frame's type name (its method name is rifty's \`eval\` wrapper's on every build).
const frame = (e) => e.stack.split('\\n')[1].trim().split(' ')[1].split('.')[0];
console.log('stats', fs.statSync('/').constructor.name);
console.log('inspect', require('node:util').inspect(fs.readFileSync));
console.log('socket', require('node:dgram').Socket.name);
process.removeAllListeners('warning');
const renamed = [];
let classes = 0;
for (const id of require('node:module').builtinModules) {
  if (id.startsWith('_')) continue;
  const exported = require(id);
  for (const key of Object.keys(exported)) {
    if (!/^[A-Z]/.test(key) || typeof exported[key] !== 'function') continue;
    classes++;
    const { name } = exported[key];
    if (name !== key && name.replace(/^_|\\d+$/g, '') === key) renamed.push(id + '.' + key + ' ' + name);
  }
}
console.log('renamed classes', renamed, classes > 50);
const http = require('node:http');
const { Socket } = require('node:net');
console.log('classes', Socket.name, http.ClientRequest.name);
new Socket().on('x', function () {
  console.log('socket frame', frame(new Error()));
}).emit('x');
setImmediate(function () {
  console.log('immediate', frame(new Error()));
  setTimeout(function () {
    console.log('timeout', frame(new Error()));
    fs.promises.open(__filename).then(async (handle) => {
      await handle.close();
      await handle.stat().catch((e) => console.log('closed', e.code, e.syscall));
      const server = http.createServer((req, res) => {
        console.log('request', req.socket.constructor.name);
        res.end();
        server.close();
      });
      server.on('connection', (socket) => console.log('connection', socket.constructor.name));
      server.listen(0, () => http.get({ port: server.address().port, agent: false }).on('response', (res) => res.resume()));
    });
  }, 1);
});
`;

test('the published worker graph keeps the names a program reads, as Node prints them', async ({
  page,
}) => {
  test.setTimeout(300_000);
  expect(process.version).toBe('v24.16.0');
  const dir = mkdtempSync(join(tmpdir(), 'published-names-'));
  let oracle: { stdout: string };
  try {
    writeFileSync(join(dir, 'names.cjs'), program);
    oracle = await promisify(execFile)(process.execPath, ['names.cjs'], { cwd: dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const workerAssets = await servePublishedAssets(page);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'published-names',
    template: 'hidden-empty',
    persistence: 'ephemeral',
    workerAssets,
  });
  try {
    await writeOwnerFile(page, '/scratch/names.cjs', program);
    const { exit, out } = await execLine(page, 'node names.cjs');
    expect(exit, out).toBe(0);
    expect(out.replaceAll('\r\n', '\n')).toBe(oracle.stdout);
  } finally {
    await closeOwner(page);
  }
});
