import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { byteClients } from '../fixtures/byte-clients.ts';
import { outsideOrigin } from '../outside-origin.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

/** A host outside, as the page's fetch reaches it: by CORS, `/closed` without it. */
function outsideServer() {
  return createServer(async (req, res) => {
    if (req.url !== '/closed') {
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('access-control-allow-headers', 'authorization, content-type');
    }
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (req.url === '/echo') return req.pipe(res);
    if (req.url === '/moved') return res.writeHead(302, { location: '/closed' }).end();
    const { authorization } = req.headers;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ path: req.url, authorization }));
  });
}

// `/closed` differs from Node: there no page stands between, and the answer is read.
const OUTSIDE = `undici 200 {"path":"/json"}
undici post sent
no CORS TypeError ORIGIN: Failed to fetch
discord.js {"path":"/v10/users/@me","authorization":"Bot token"}
bytes HTTP/1.1 200 OK, true, HTTP/1.1 200 OK, true
`;
const NO_CORS = `fetch /closed TypeError fetch failed | no answer from ORIGIN can be read
fetch /moved TypeError fetch failed | no answer from ORIGIN can be read
RIFTY_FETCH_FAILED fetch: no answer from ORIGIN
`;

// COI Workbench terminal; the no-COI twin: tests/no-coi/no-coi-byte-clients.spec.ts.
test('undici, discord.js and raw sockets speak HTTP/1.1 as in Node', async ({ page }) => {
  test.setTimeout(240_000);
  const outside = outsideServer();
  await once(outside.listen(0), 'listening');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'byte-clients',
    registryUrl: '/npm-registry',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(byteClients.files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const { port } = outside.address() as AddressInfo;
    const commands = {
      ...byteClients.commands,
      // Without the table of ports nothing tells one holder from the next.
      'node rebound.mjs': 'no answer\n',
      [`node outside.mjs ${outsideOrigin(`http://localhost:${port}`)}`]: OUTSIDE,
      [`node no-cors.mjs ${outsideOrigin(`http://localhost:${port}`)}`]: NO_CORS,
    };
    for (const [line, output] of Object.entries(commands)) {
      const run = await execLine(page, line);
      expect.soft(run.out.replaceAll('\r\n', '\n'), line).toBe(output);
      expect.soft(run.exit, line).toBe(0);
    }
  } finally {
    await closeOwner(page);
    outside.closeAllConnections();
    outside.close();
  }
});
