import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';
import type * as Fixture from './fixtures/sealed-playground-workbench.ts';

const options = {
  workspaceId: 'bu-execsync-admission',
  plan: {
    kind: 'node-cli',
    id: 'scratch',
    starterId: 'execsync',
    templateId: 'browser-unit:execsync',
    firstMaterialization: { kind: 'install' },
    entryPath: '/parent.cjs',
    files: {
      '/package.json': '{"name":"admission","private":true}',
      '/parent.cjs': `const cp = require('child_process');
process.stdin.once('data', () => {
  console.log('calling child');
  cp.execSync('node child.cjs');
});
console.log('parent ready');`,
      '/child.cjs': "require('fs').writeFileSync('/tmp/orphan', 'launched')",
    },
  },
} as const;

for (const cancel of ['stop parent', 'close project'] as const) {
  test(`execSync waiting for an install cannot start after ${cancel}`, async ({
    page,
    context,
  }) => {
    const file = 'tests/integration/fixtures/registry/local-npx/acorn-8.15.0.tgz';
    const archive = await readFile(file);
    const manifest = JSON.parse(
      execFileSync('tar', ['-xOzf', file, 'package/package.json'], { encoding: 'utf8' }),
    );
    await context.route('**/npm-registry/acorn', (route) => {
      const dist = {
        tarball: new URL('acorn/-/acorn-8.15.0.tgz', route.request().url()).href,
        integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`,
      };
      return route.fulfill({
        json: {
          name: 'acorn',
          'dist-tags': { latest: manifest.version },
          versions: { [manifest.version]: { ...manifest, dist } },
        },
      });
    });
    let arrived!: () => void;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await context.route('**/acorn-8.15.0.tgz', async (route) => {
      arrived();
      await gate;
      await route.fulfill({ body: archive });
    });
    await gotoHarness(page);
    await bootOwner(page, options);
    const launches: string[] = [];
    page.on('worker', (worker) => launches.push(worker.url()));
    const firstWorker = page.waitForEvent('worker');
    const session = await page.evaluateHandle(async (url) => {
      const fixture = (await import(/* @vite-ignore */ url)) as typeof Fixture;
      const project = fixture.currentProject();
      const terminal = project.terminals.open();
      const installer = project.terminals.open();
      let transcript = '';
      terminal.attach((chunk) => {
        transcript += chunk;
      });
      return {
        project,
        terminal,
        installer,
        run: terminal.run('node parent.cjs'),
        output: () => transcript,
      };
    }, sealedWorkbenchFixtureUrl);
    const output = () => session.evaluate(({ output }) => output());
    try {
      await expect.poll(output, { timeout: 30000 }).toContain('parent ready');
      const parent = await firstWorker;
      const stopped = new Promise<void>((resolve) => parent.once('close', () => resolve()));
      const installing = session.evaluate(
        ({ installer }) => installer.run('npm install acorn@8.15.0').exited,
      );
      await Promise.race([
        blocked,
        installing.then((exit) => {
          throw new Error(`install exited early ${JSON.stringify(exit)}`);
        }),
      ]);
      await session.evaluate(({ terminal }) => terminal.write('go\n'));
      await expect.poll(output, { timeout: 10000 }).toContain('calling child');
      if (cancel === 'stop parent') {
        const stopping = session.evaluate(({ run }) => run.stop());
        await stopped;
        release();
        expect(await stopping).toEqual({ code: null, signal: 'SIGTERM' });
      } else {
        // Session tools drain behind the install *before* terminal teardown.
        // Release the tarball after starting close, while the parent is still blocked.
        const closing = await session.evaluateHandle(({ project }) => ({ done: project.close() }));
        release();
        await closing.evaluate(({ done }) => done);
        await closing.dispose();
      }
      const exit = await installing;
      if (cancel === 'stop parent') expect(exit.code).toBe(0);

      // Another admitted Worker proves the queue released and bounds the observed launches.
      const result = await page.evaluate(
        async ({ url, options, reopen }) => {
          const fixture = (await import(/* @vite-ignore */ url)) as typeof Fixture;
          const workbench = fixture.currentWorkbench();
          const project = reopen
            ? await workbench.openProject(
                workbench.playground.define(await fixture.projectPlan(options)),
              )
            : fixture.currentProject();
          try {
            const terminal = project.terminals.open();
            let out = '';
            terminal.attach((chunk) => {
              out += chunk;
            });
            const run = terminal.run(
              `node -e "console.log('next',require('fs').existsSync('/tmp/orphan'))"`,
            );
            const code = await run.exitCode;
            await terminal.close();
            return { code, out: out.trim() };
          } finally {
            if (reopen) await project.close();
          }
        },
        { url: sealedWorkbenchFixtureUrl, options, reopen: cancel === 'close project' },
      );
      expect(launches).toHaveLength(2);
      expect(result).toEqual({ code: 0, out: 'next false' });
    } finally {
      release();
      await session.dispose();
      await closeOwner(page);
    }
  });
}
