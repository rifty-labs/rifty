import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import {
  bootOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

/** Ports free on this machine, for the real Node: a runner may use any fixed one. */
const freePorts = async () => {
  const servers = [1, 2, 3].map(() => createServer().listen(0));
  await Promise.all(servers.map((server) => once(server, 'listening')));
  const ports = servers.map((server) => (server.address() as AddressInfo).port);
  await Promise.all(servers.map((server) => once(server.close(), 'close')));
  return ports.join();
};

// ADR-0671.
for (const [file, title] of [
  ['port-owner.mjs', 'who listens on a port, and when it is free again: as in Node'],
  [
    'port-thread.mjs',
    'a server in a thread answers its main thread and another process: as in Node',
  ],
] as const) {
  test(title, async ({ page }) => {
    const program = fileURLToPath(new URL(`./fixtures/${file}`, import.meta.url));
    const node = execFileSync(process.execPath, [program], {
      encoding: 'utf8',
      env: { ...process.env, PORTS: await freePorts() },
    });
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: `bu-${file.slice(0, -4)}`,
      template: 'hidden-empty',
      persistence: 'ephemeral',
    });
    await execLine(page, 'npm install');
    await writeOwnerFile(page, `/scratch/${file}`, readFileSync(program, 'utf8'));
    const rifty = await page.evaluate(
      async ([url, file]) => {
        const fixture = await import(/* @vite-ignore */ url);
        const terminal = fixture.currentProject().terminals.open();
        let out = '';
        terminal.attach((chunk: string) => {
          out += chunk;
          console.log(chunk); // Into the trace: where it stopped, if it hangs.
        });
        await terminal.run(`node ${file}`).exited;
        return out;
      },
      [sealedWorkbenchFixtureUrl, file] as const,
    );
    expect(rifty.replaceAll('\r', '').trim()).toBe(node.trim());
  });
}
