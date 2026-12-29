import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { globalWebSocket } from '../fixtures/global-websocket.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

const both = `
const { close } = WebSocket.prototype;
let asked = 0;
const outside = new WebSocket({ toString: () => (++asked === 1 ? 'wss://localhost:2/' : 'ws://localhost:2/') });
const taken = outside.close;
const project = new WebSocket('ws://localhost:2/');
close.call(project);
close.call(outside);
console.log(outside.url, asked, taken === close, project.readyState, outside.readyState);
outside.onclose = ({ code }) => console.log('outside', code);
`;

// COI Workbench terminal; the no-COI twin: tests/no-coi/no-coi-global-websocket.spec.ts.
test('the global WebSocket reaches a ws server of the project, in its process and another, as in Node', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const reads: string[] = [];
  page.context().on('request', (request) => {
    if (request.url().includes('/node-websocket.js')) reads.push(request.url());
  });
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'global-websocket',
    registryUrl: '/npm-registry',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(globalWebSocket.files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    // A server and an address outside the project read no file.
    const outside = await execLine(
      page,
      `node -e "const s=new WebSocket('ws://rifty.invalid:1/');s.onclose=({code})=>console.log(String(code))"`,
    );
    expect([outside.out.trim(), outside.exit, reads.length]).toEqual(['1006', 0, 0]);
    // Both kinds in one program: an address read once chooses, a method taken before serves either.
    await writeOwnerFile(page, '/scratch/both.cjs', both);
    const mixed = await execLine(page, 'node both.cjs');
    expect([stripVTControlCharacters(mixed.out).replaceAll('\r\n', '\n'), mixed.exit]).toEqual([
      'wss://localhost:2/ 1 true 2 2\noutside 1006\n',
      0,
    ]);
    for (const [mode, line] of [
      ['own', 'node main.mjs own'],
      ['other', 'node main.mjs other'],
      ['failsOther', 'node fails.mjs other'],
    ] as const) {
      const run = await execLine(page, line);
      const out = stripVTControlCharacters(run.out).replaceAll('\r\n', '\n');
      expect.soft(out, mode).toBe(globalWebSocket.node[mode]);
      expect.soft(run.exit, mode).toBe(0);
    }
    // One for each program with a client: `own`, `other` and its `leaves.mjs`, `fails.mjs` and its child, `both.cjs`.
    expect(reads.length).toBe(6);
  } finally {
    await closeOwner(page);
  }
});
