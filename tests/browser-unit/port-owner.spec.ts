import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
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
  ['port-start.mjs', 'clients of a server that starts or is killed: as in Node'],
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

test('the port of a project’s server entry answers while the entry runs: as in Node', async ({
  page,
}) => {
  const program = fileURLToPath(new URL('./fixtures/port-entry.mjs', import.meta.url));
  const [port] = (await freePorts()).split(',');
  const node = await new Promise<string>((resolve, reject) => {
    const child = execFile(process.execPath, [program], { env: { ...process.env, PORT: port } });
    let out = '';
    child.on('error', reject).on('exit', () => resolve(out));
    child.stdout?.on('data', (chunk: string) => {
      out += chunk;
      if (out.includes('done')) child.kill();
    });
  });
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-port-entry',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-server',
      id: 'scratch',
      starterId: 'bu-port-entry',
      templateId: 'browser-unit:port-entry',
      files: {
        '/package.json': '{"name":"bu-port-entry","version":"0.0.0","type":"module"}\n',
        '/src/main.js': readFileSync(program, 'utf8'),
      },
      dependencies: {},
      firstMaterialization: { kind: 'install' },
      entryPath: '/src/main.js',
      port: 4393,
    },
  });
  const rifty = await page.evaluate(async (url) => {
    const fixture = await import(/* @vite-ignore */ url);
    const run = fixture.currentProject().run();
    let out = '';
    await new Promise<void>((resolve) => {
      void run.exited.then(resolve, resolve);
      run.terminal.attach((chunk: string) => {
        out += chunk;
        console.log(chunk);
        if (out.includes('done')) resolve();
      });
    });
    return out;
  }, sealedWorkbenchFixtureUrl);
  await closeOwner(page);
  const said = (out: string) => stripVTControlCharacters(out).match(/^(while|after).*$/gm);
  expect(said(rifty.replaceAll('\r', '')), rifty).toEqual(said(node));
});
