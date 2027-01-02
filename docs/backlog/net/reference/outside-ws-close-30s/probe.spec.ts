// Is what a program wrote safe behind `ws.close()` with a server that first reads 35 s later? Live Node, then the COI
// Workbench. Copy into `tests/browser-unit/`; `WS_DIR`: the folder of `program.js`, `runs.txt` is appended there.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Duplex } from 'node:stream';
import { test } from '@playwright/test';
import { npmTreeFiles } from '../../tools/node-parity-runner/src/npm-tree-files.ts';
import { bootOwner, closeOwner, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { runOwnerCommand } from './fixtures/message-port-ref-cases.ts';
interface Peer {
  readonly _socket: Duplex;
  on(event: 'message', listener: (data: Buffer) => void): void;
  on(event: 'error', listener: () => void): void;
  once(event: 'close', listener: (code: number) => void): void;
  terminate(): void;
}
const { WebSocketServer } = createRequire(
  new URL('../../tools/node-parity-runner/cases/http/x.ts', import.meta.url),
)('ws') as {
  WebSocketServer: new (options: { noServer: true }) => {
    readonly clients: Set<Peer>;
    handleUpgrade(req: unknown, socket: Duplex, head: Buffer, done: (peer: Peer) => void): void;
  };
};
const E = process.env.WS_DIR as string;
test('ws.close(), a server that reads at 35 s', async ({ page }) => {
  test.setTimeout(240_000);
  const http = createServer((_q, r) => r.end());
  const wss = new WebSocketServer({ noServer: true });
  let gone: Promise<string>[] = [];
  http.on('upgrade', (req, socket, head) =>
    wss.handleUpgrade(req, socket, head, (peer) => {
      const [, , at, kib] = (req.url ?? '').split(/[/d]/);
      const ms = Number(at);
      let bytes = 0;
      peer._socket.pause();
      setTimeout(() => peer._socket.resume(), ms);
      peer.on('message', (d: Buffer) => {
        bytes += d.length;
      });
      peer.on('error', () => {});
      gone.push(
        new Promise((ok) =>
          peer.once('close', (c) =>
            ok(`S|${kib}K d${ms} got ${bytes} of ${Number(kib) * 1024}, close ${c}`),
          ),
        ),
      );
    }),
  );
  await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
  const { port } = http.address() as AddressInfo;
  const told = async (host: string, run: () => Promise<string>) => {
    gone = [];
    const t = Date.now();
    const out = await run();
    const ms = Date.now() - t;
    appendFileSync(
      `${E}/runs.txt`,
      `## ${host}, process ${(ms / 1000).toFixed(1)} s\n${out
        .replaceAll('\r', '')
        .split('\n')
        .filter((l) => l.startsWith('C|') || l.startsWith('exit'))
        .join('\n')}\n${(await Promise.all(gone)).join('\n')}\n`,
    );
  };
  const program = readFileSync(`${E}/program.js`, 'utf8');
  const dir = mkdtempSync(join(tmpdir(), 'ws-close-'));
  const files = {
    ...npmTreeFiles(
      new URL('../../tools/node-parity-runner/fixtures/npm/ws/', import.meta.url),
      'v8',
    ),
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  writeFileSync(join(dir, 'p.cjs'), `process.env.TO = '127.0.0.1:${port}';\n${program}`);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-ws-close',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/w/${path}`, text);
    await writeOwnerFile(
      page,
      '/scratch/w/p.cjs',
      `process.env.TO = 'outside.localhost:${port}';\n${program}`,
    );
    await told(
      'Node',
      () =>
        new Promise((ok) => {
          const child = spawn(process.execPath, ['p.cjs'], {
            cwd: dir,
            stdio: ['ignore', 'pipe', 'inherit'],
          });
          let out = '';
          child.stdout.setEncoding('utf8').on('data', (c) => {
            out += c;
          });
          child.once('close', (code) => ok(`${out}exit ${code}`));
        }),
    );
    await told('rifty, COI Workbench', async () => {
      const r = await runOwnerCommand(page, 'node w/p.cjs', 90_000);
      return `${r.out}\nexit ${r.exit}${r.timedOut ? ' TIMEOUT' : ''}`;
    });
  } finally {
    await closeOwner(page);
    for (const c of wss.clients) c.terminate();
    http.close();
  }
});
