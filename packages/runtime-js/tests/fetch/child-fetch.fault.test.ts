import '../../src/builtins/index.ts';
import './child-fetch-gc.mjs?raw';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { spawn } from '../../src/builtins/child_process.ts';
import { installNodeFetch } from '../../src/builtins/fetch/install.ts';
import { writeFileSync } from '../../src/builtins/fs.ts';
import { installBlobKeepalive } from '../../src/builtins/host-async-keepalive.ts';
import { activeRefs } from '../../src/internal/event-loop-keepalive.ts';
import { outsideHost } from './outside-host.mjs';

it(
  'backpressure neither holds the child open nor retains it after exit',
  { timeout: 30000 },
  () => {
    const program = fileURLToPath(new URL('./child-fetch-gc.mjs', import.meta.url));
    const output = execFileSync(process.execPath, ['--expose-gc', '--import', 'tsx', program], {
      encoding: 'utf8',
      timeout: 25000,
    });
    expect(JSON.parse(output)).toEqual({
      codes: [0, 3, 'SIGTERM'],
      refs: 0,
      retained: [false, false, false],
    });
  },
);

it('same-realm reads, failures and cancellation drain like Node', { timeout: 30000 }, async () => {
  let finish: (() => void) | undefined;
  const server = createServer((req, res) => {
    if (req.url === '/finish') {
      finish?.();
      return res.end();
    }
    if (req.url === '/empty') return res.writeHead(204).end();
    if (req.url === '/reject') return res.destroy();
    res.write('hello-');
    if (req.url === '/unread' || req.url === '/pending') {
      finish = () => res.end('world');
      return;
    }
    setTimeout(() => (req.url === '/disconnect' ? res.destroy() : res.end('world')), 100);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback address');
    const url = `http://127.0.0.1:${address.port}`;
    // Only a pending pull keeps the child alive long enough to release the tail.
    const releaseTail = `setTimeout(() => {
      console.log('waiting');
      fetch('${url}/finish');
    }, 25).unref();`;
    const target = { fetch };
    installNodeFetch(target);
    installBlobKeepalive(globalThis);
    const original = globalThis.fetch;
    try {
      globalThis.fetch = target.fetch;
      for (const [path, body] of Object.entries({
        unread: `${releaseTail} return res.status`,
        pending: `
          const reader = res.body.getReader();
          const first = await reader.read();
          ${releaseTail}
          const second = await reader.read();
          return [first.value.length, second.value.length].join(',');
        `,
        disconnect: 'await res.text()',
        reject: 'await res.text()',
        empty: 'return res.status',
        cancel: 'await res.body.cancel();return "cancel"',
        abort: 'ctl.abort();await res.text()',
        blob: `
          const reader = new Blob([new Uint8Array(16777216)]).stream().getReader();
          const pending = reader.read();
          await reader.cancel();
          await pending;
          return 'cancel';
        `,
      })) {
        const start =
          path === 'blob'
            ? ''
            : `const ctl = new AbortController(); const res = await fetch('${url}/${path}', {signal: ctl.signal});`;
        const source = `(async()=>{${start}${body}})().then(v=>console.log(v),e=>console.log(e.name))`;
        const oracle = await promisify(execFile)(process.execPath, ['-e', source], {
          timeout: 5000,
        });
        writeFileSync('/child.cjs', source.replaceAll('127.0.0.1', outsideHost));
        const child = spawn('node', ['/child.cjs']);
        let out = '';
        for (const pipe of [child.stdout, child.stderr])
          pipe.on('data', (chunk) => {
            out += chunk;
          });
        child.stdin.end();
        const code = await new Promise((resolve) => child.once('close', resolve));
        expect([code, out, activeRefs()], path).toEqual([0, oracle.stdout, 0]);
      }
    } finally {
      globalThis.fetch = original;
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
