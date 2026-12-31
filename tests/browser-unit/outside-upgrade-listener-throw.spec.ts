import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import {
  binaryPrograms,
  upgradePrograms,
  upgradeServer,
} from '../../tools/node-parity-runner/cases/http/websocket-outside-listener-programs.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { runNodeOracle, runOwnerCommand } from './fixtures/message-port-ref-cases.ts';

const rows = (output: string): string[] =>
  output
    .replaceAll('\r', '')
    .split('\n')
    .filter((line) => line.startsWith('U|'));

/** Of the report of an error that ends the process: the line of the throw, its source and the caret. */
const place = (output: string): readonly string[] | undefined =>
  /:(\d+)\n(.*)\n( *\^)\n/u.exec(output.replaceAll('\r', ''))?.slice(1);

// C32: what a listener of a WebSocket to the outside, opened by `http.request` with `Upgrade`, throws is
// uncaught, told before the ticks and jobs it queued; its exit and the place its report names as Node's.
// Each program verbatim in live Node and as `node <file>` in the COI Workbench terminal, against the npm
// `ws` server. And a binary frame past the program's own `WebSocket.prototype.binaryType`.
test('a throw of a listener of an outside upgraded socket is uncaught, in Node order', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const http = createServer();
  const server = upgradeServer({ server: http });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const { port } = http.address() as AddressInfo;
  try {
    const programs = (host: string) => ({
      ...upgradePrograms({ host, port }, { order: true }),
      ...binaryPrograms({ host, port }),
    });
    const node = programs('127.0.0.1');
    // Not a loopback address for the guest: that is a server of the project.
    const guest = programs('outside.localhost');
    const oracles = new Map<string, Awaited<ReturnType<typeof runNodeOracle>>>();
    for (const [file, source] of Object.entries(node))
      oracles.set(file, await runNodeOracle(source));
    expect(rows(oracles.get('data-both.cjs')?.stdout ?? '')).toEqual([
      'U|upgraded 101',
      'U|data frame 1',
      'U|uncaughtException uncaughtException: data 1',
      'U|data 1 tick',
      'U|data 1 job',
      'U|data frame 2',
      'U|close',
    ]);
    for (const file of Object.keys(binaryPrograms({ host: '', port: 0 })))
      expect(rows(oracles.get(file)?.stdout ?? ''), file).toEqual([
        'U|upgraded 101',
        'U|data 82030100ff',
        'U|data 82030200ff',
        'U|close',
      ]);
    expect(oracles.get('data-rejection.cjs')?.code).toBe(1);
    expect(place(oracles.get('data-rejection.cjs')?.stderr ?? '')?.slice(1)).toEqual([
      '  throw new Error(label);',
      '  ^',
    ]);
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: 'bu-outside-upgrade-listener-throw',
      template: 'hidden-empty',
      persistence: 'ephemeral',
    });
    try {
      // `node` needs the package-tree readiness stamp that an install publishes.
      const install = await execLine(page, 'npm install');
      expect(install.exit, install.out).toBe(0);
      for (const [file, source] of Object.entries(guest)) {
        const oracle = oracles.get(file);
        await writeOwnerFile(page, `/scratch/${file}`, source);
        const run = await runOwnerCommand(page, `node ${file}`, 20_000);
        expect.soft(run.timedOut, `${file}: ${run.out}`).toBe(false);
        expect.soft(rows(run.out), `${file}: ${run.out}`).toEqual(rows(oracle?.stdout ?? ''));
        expect.soft(run.exit, `${file}: ${run.out}`).toBe(oracle?.code);
        expect.soft(place(run.out), `${file}: ${run.out}`).toEqual(place(oracle?.stderr ?? ''));
      }
    } finally {
      await closeOwner(page);
    }
  } finally {
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(resolve));
    await new Promise<void>((resolve) => http.close(() => resolve()));
  }
});
