import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  holdNames,
  holdPrograms,
  holdServer,
} from '../../tools/node-parity-runner/cases/http/websocket-outside-hold-programs.ts';
import { npmTreeFiles } from '../../tools/node-parity-runner/src/npm-tree-files.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { runOwnerCommand } from './fixtures/message-port-ref-cases.ts';

const rows = (output: string): string[] =>
  output
    .replaceAll('\r', '')
    .split('\n')
    .filter((line) => line.startsWith('H|'));

const trees = (tree: 'v7' | 'v8') =>
  npmTreeFiles(new URL('../../tools/node-parity-runner/fixtures/npm/ws/', import.meta.url), tree);

/** Live Node in `dir`; a run past the deadline is held. */
function runNode(dir: string, file: string): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let stdout = '';
    const deadline = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Node held ${file}:\n${stdout}`));
    }, 10_000);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.once('close', (code) => {
      clearTimeout(deadline);
      resolve({ code, stdout });
    });
  });
}

// C34: an outside socket `http.request` upgraded (the npm `ws` client's way) holds the process until it
// is `unref()`ed or destroyed, as Node's; after `end()` until the server closes it (declared). Each program
// verbatim in live Node and as `node <file>` in the COI Workbench terminal, against the npm `ws` server,
// which holds each connection until the program says something still holds it: no clock but that
// one-second timer's.
test('an outside upgraded socket holds the process until unref() or destroy(), as in Node; a small last write arrives', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const http = createServer();
  const server = holdServer(http);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const { port } = http.address() as AddressInfo;
  const dir = await mkdtemp(join(tmpdir(), 'rifty-outside-upgrade-hold-'));
  try {
    const node = holdPrograms({ host: '127.0.0.1', port });
    // Not a loopback address for the guest: that is a server of the project.
    const guest = holdPrograms({ host: 'outside.localhost', port });
    const at = (name: string) => {
      const tree = node[name]?.ws;
      return { tree, file: `${tree ?? '.'}/row-${holdNames.indexOf(name)}.cjs` };
    };
    for (const tree of ['v7', 'v8'] as const)
      for (const [path, text] of Object.entries(trees(tree))) {
        await mkdir(dirname(join(dir, tree, path)), { recursive: true });
        await writeFile(join(dir, tree, path), text);
      }
    const oracles = new Map<string, Awaited<ReturnType<typeof runNode>>>();
    for (const name of holdNames) {
      const { file } = at(name);
      await writeFile(join(dir, file), node[name]?.code ?? '');
      const release = server.hold();
      try {
        oracles.set(name, await runNode(dir, file));
      } finally {
        release();
      }
      const { sends } = node[name] ?? {};
      if (sends) expect.soft(await server.received(), `Node, ${name}`).toBe(sends.bytes);
    }
    expect(rows(oracles.get('upgrade, unref()')?.stdout ?? '')).toEqual(['H|upgraded']);
    expect(rows(oracles.get('ws@8 terminate(), the server reads nothing')?.stdout ?? '')).toEqual([
      'H|open',
      'H|close 1006',
    ]);
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: 'bu-outside-upgrade-socket-hold',
      template: 'hidden-empty',
      persistence: 'ephemeral',
    });
    try {
      // `node` needs the package-tree readiness stamp that an install publishes.
      const install = await execLine(page, 'npm install');
      expect(install.exit, install.out).toBe(0);
      for (const tree of ['v7', 'v8'] as const)
        for (const [path, text] of Object.entries(trees(tree)))
          await writeOwnerFile(page, `/scratch/${tree}/${path}`, text);
      for (const name of holdNames) {
        const { tree, file } = at(name);
        const oracle = oracles.get(name);
        const path = tree === undefined ? file.slice(2) : file;
        await writeOwnerFile(page, `/scratch/${path}`, guest[name]?.code ?? '');
        const release = server.hold();
        try {
          const run = await runOwnerCommand(page, `node ${path}`, 20_000);
          expect.soft(run.timedOut, `${name}: ${run.out}`).toBe(false);
          const node = oracle?.stdout ?? '';
          const declared = guest[name]?.declared?.(node) ?? node;
          expect.soft(rows(run.out), `${name}: ${run.out}`).toEqual(rows(declared));
          expect.soft(run.exit, `${name}: ${run.out}`).toBe(oracle?.code);
        } finally {
          release();
        }
        const { sends } = guest[name] ?? {};
        if (sends) expect.soft(await server.received(), name).toBe(sends.lost ?? sends.bytes);
      }
    } finally {
      await closeOwner(page);
    }
  } finally {
    await server.close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});
