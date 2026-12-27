/** The list of previews names a port once a server stays on it (#1831). */
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';

const PROGRAM = `import http from 'node:http';
import net from 'node:net';
const second = http.createServer((req, res) => res.end('second'));
const first = http.createServer((req, res) => {
  res.end('first');
  if (req.url !== '/again') return;
  setTimeout(() => { first.close(); second.listen(5173, () => http.createServer().listen(3002)); }, 50);
});
first.listen(5173, () => {
  // As react-router-serve looks for a free port, on a busy machine.
  const search = net.createServer();
  search.listen(3000, () => {
    const until = performance.now() + 20;
    while (performance.now() < until);
    search.close(() => setTimeout(() => http.createServer().listen(3001), 100));
  });
});
`;

test('a port tried and given up is not announced, one that changes its server stays', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-announced',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'announced',
      templateId: 'browser-unit:announced',
      files: { '/package.json': '{"private":true}', '/program.mjs': PROGRAM },
      firstMaterialization: { kind: 'install' },
      entryPath: '/program.mjs',
    },
  });
  try {
    const seen = await page.evaluate(async (fixtureUrl) => {
      const fixture = await import(/* @vite-ignore */ fixtureUrl);
      const lists: number[][] = [];
      const waits = new Map<number, () => void>();
      const announced = (port: number) => new Promise<void>((resolve) => waits.set(port, resolve));
      fixture.currentSessionTools().previews.subscribe((entries: { port: number }[]) => {
        const ports = entries.map(({ port }) => port).sort();
        if (ports.length > 0 && ports.join() !== lists.at(-1)?.join()) lists.push(ports);
        for (const port of ports) waits.get(port)?.();
      });
      const ask = async (path: string) => (await fetch(`/preview/5173/${path}`)).text();
      const searched = announced(3001);
      fixture.currentProject().terminals.open().run('node program.mjs');
      await searched;
      const changed = announced(3002);
      const answers = [await ask('again')];
      await changed;
      return { lists, answers: [...answers, await ask('')] };
    }, sealedWorkbenchFixtureUrl);
    expect(seen).toEqual({
      lists: [[5173], [3001, 5173], [3001, 3002, 5173]],
      answers: ['first', 'second'],
    });
  } finally {
    await closeOwner(page);
  }
});
