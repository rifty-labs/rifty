import { createHttpServer as createServer } from '@riftydev/net';
import '@riftydev/net/register-builtins';
import { afterAll, expect, it, vi } from 'vitest';
import '../../packages/runtime-js/src/builtins/index.ts';
import { spawn } from '../../packages/runtime-js/src/builtins/child_process.ts';
import { installNodeFetch } from '../../packages/runtime-js/src/builtins/fetch/install.ts';
import { writeFileSync } from '../../packages/runtime-js/src/builtins/fs.ts';
import { riftyProcess } from '../../packages/runtime-js/src/builtins/process.ts';

// A browser's end of it; a program over it in Chromium: tests/fixtures/byte-clients/no-cors.mjs.
const original = globalThis.fetch;
vi.stubGlobal('location', { protocol: 'https:', origin: 'https://app.test' });
globalThis.fetch = async () => {
  throw new TypeError('Failed to fetch');
};
installNodeFetch(globalThis as never);
afterAll(() => {
  globalThis.fetch = original;
  vi.unstubAllGlobals();
});

it('a same-realm child that a server of the project sends outside is told of its headers and of no answer, not its parent', async () => {
  const parent = vi.spyOn(riftyProcess, 'emitWarning').mockImplementation(() => {});
  const server = createServer((_, res) => {
    res.writeHead(307, { location: 'https://outside.test/' }).end();
  });
  await new Promise<void>((resolve) => server.listen(4301, () => resolve()));
  writeFileSync(
    '/child.cjs',
    `const headers = { referer: 'http://localhost/', 'sec-fetch-mode': 'cors' };
    fetch('http://localhost:4301/', { headers }).catch(({ message, cause }) =>
      console.log(message, '|', cause.message.slice(0, 35)));`,
  );
  const child = spawn('node', ['/child.cjs']);
  const heard = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr'] as const)
    child[name].on('data', (chunk) => {
      heard[name] += chunk;
    });
  await new Promise((resolve) => child.once('close', resolve));
  server.close();
  expect(heard.stdout).toBe('fetch failed | no answer from https://outside.test\n');
  expect(heard.stderr.match(/\[RIFTY_\w+\] Warning: .+?(?= is | can )/g)).toEqual([
    "[RIFTY_FETCH_HEADER] Warning: fetch: the 'referer' header",
    '[RIFTY_FETCH_FAILED] Warning: fetch: no answer from https://outside.test',
  ]);
  expect(parent).not.toHaveBeenCalled();
  parent.mockRestore();
});
