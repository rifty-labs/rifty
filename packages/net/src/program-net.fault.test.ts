/**
 * A realm runs programs one after another beside the page's server (no-COI). The fault: that server's
 * answer stalls, from a request that came in during a program. In Node it is another process's socket.
 */
import { once } from 'node:events';
import { expect, it, onTestFinished } from 'vitest';
import { openProgramNet } from './builtins.ts';
import { requestSiblingRealm } from './cross-realm/loopback.ts';
import { createServer } from './http/index.ts';
import { handleNames } from './port-registrations.ts';
import { dispatchToPort } from './registry.ts';

let port = 19_480;
/** `/slow` sends its head and a part, then stalls until `release`. */
async function listening() {
  const held: (() => void)[] = [];
  const server = createServer((req, res) => {
    if (req.url !== '/slow') return void res.end('page');
    res.writeHead(200);
    res.write('head ');
    held.push(() => res.end('tail'));
  });
  const at = ++port;
  server.listen(at);
  await once(server as never, 'listening');
  onTestFinished(() => void server.close());
  const release = () => {
    for (const end of held.splice(0)) end();
  };
  return { port: at, release };
}
const url = (at: number, path = '/') => `http://localhost:${at}${path}`;

it("a stalled answer of the page's server holds no program and outlives its end", async () => {
  const page = await listening();
  const program = openProgramNet();
  const slow = await dispatchToPort(page.port, new Request(url(page.port, '/slow')));
  expect(handleNames()).toEqual([]);
  expect([program.holdLoop(), program.end()]).toEqual([false, false]);
  page.release();
  expect(await slow.text()).toBe('head tail');
  expect(await (await dispatchToPort(page.port, new Request(url(page.port)))).text()).toBe('page');
});

it('so does one asked for from another realm', async () => {
  const page = await listening();
  const program = openProgramNet();
  const slow = await requestSiblingRealm(
    page.port,
    {
      url: url(page.port, '/slow'),
      method: 'GET',
      headers: [],
      body: null,
      signal: new AbortController().signal,
    },
    30,
    new Error('refused'),
  );
  expect([program.holdLoop(), program.end()]).toEqual([false, false]);
  page.release();
  expect(await slow.text()).toBe('head tail');
});

it("the program's own server's stalled answer holds it, and is open at its end", async () => {
  const program = openProgramNet();
  const own = await listening();
  const slow = await dispatchToPort(own.port, new Request(url(own.port, '/slow')));
  expect(handleNames()).toEqual(['TCPSocketWrap', 'TCPServerWrap']);
  expect([program.holdLoop(), program.end()]).toEqual([true, true]);
  own.release();
  await slow.text();
});
