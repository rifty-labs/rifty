import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { buildPublishedWorkerGraphs } from '../../tools/publishing/build-workbench-assets.mjs';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// Names a program reads off rifty's builtins, and one value rifty derives from a name
// (`err.syscall` = `fn.name`): an identifier minifier renames all of them (`Stats` → `In`,
// `at Immediate.` → `at _l.`, `EBADF OD`).
const program = `const fs = require('node:fs');
// A frame's type name (its method name is rifty's \`eval\` wrapper's on every build).
const frame = (e) => e.stack.split('\\n')[1].trim().split(' ')[1].split('.')[0];
console.log('stats', fs.statSync('/').constructor.name);
console.log('inspect', require('node:util').inspect(fs.readFileSync));
console.log('socket', require('node:dgram').Socket.name);
setImmediate(function () {
  console.log('immediate', frame(new Error()));
  setTimeout(function () {
    console.log('timeout', frame(new Error()));
    fs.promises.open(__filename).then(async (handle) => {
      await handle.close();
      await handle.stat().catch((e) => console.log('closed', e.code, e.syscall));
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
  // The bytes `dist/assets` publishes (both graphs, as `pnpm build:libs`), served as they are:
  // no Vite transform between them and the Worker.
  const [{ workerResult, entryOutputs, wasmSources }, { workerResult: noCoi }] =
    await buildPublishedWorkerGraphs();
  const files = new Map<string, Uint8Array>();
  for (const file of [...workerResult.outputFiles, ...noCoi.outputFiles])
    files.set(basename(file.path), file.contents);
  for (const [name, source] of Object.entries(wasmSources)) files.set(name, readFileSync(source));
  await page.context().route('**/published-assets/*', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1) ?? '';
    const body = files.get(name);
    if (body === undefined) return route.fulfill({ status: 404 });
    return route.fulfill({
      body: Buffer.from(body),
      contentType: name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
      headers: {
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    });
  });
  const base = '/published-assets/';
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'published-names',
    template: 'hidden-empty',
    persistence: 'ephemeral',
    workerAssets: {
      workers: {
        owner: base + entryOutputs['owner-worker'],
        kernel: base + entryOutputs['kernel-worker'],
        node: base + entryOutputs['node-worker'],
        devServer: base + entryOutputs['dev-server-worker'],
        typescript: base + entryOutputs['typescript-worker'],
      },
      wasm: { sqlite: `${base}sql-wasm.wasm` },
    },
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
