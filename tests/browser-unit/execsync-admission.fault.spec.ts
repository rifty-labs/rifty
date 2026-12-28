import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  sourceWorkerAssets,
} from './fixtures.ts';
import type * as Fixture from './fixtures/sealed-playground-workbench.ts';

const options = {
  workspaceId: 'bu-execsync-admission',
  persistence: 'required',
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
  if (process.argv[2] === 'spawnSync') {
    cp.spawnSync(process.execPath, ['child.cjs'], {stdio: 'inherit'});
  } else cp.execSync('node child.cjs');
  process.exit(0);
});
console.log('parent ready');`,
      '/next.cjs': "console.log('next',require('fs').existsSync('/tmp/orphan'))",
      '/child.cjs': "require('fs').writeFileSync('/tmp/orphan', 'launched')",
    },
  },
} as const;

for (const [method, cancel] of [
  ['execSync', 'close during SCM refresh'],
  ['spawnSync', 'close during TS disposal'],
  ['shell', 'stop run'],
  ['shell', 'close project'],
  ['execSync', 'dirty close refused'],
  ['execSync', 'stop parent'],
  ['execSync', 'close project'],
  ['spawnSync', 'stop parent'],
  ['spawnSync', 'close project'],
] as const) {
  test(`${method} waiting for an install: ${cancel}`, async ({ page, context }) => {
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
    let download!: () => void;
    const blocked = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      download = resolve;
    });
    await context.route('**/acorn-8.15.0.tgz', async (route) => {
      arrived();
      await gate;
      await route.fulfill({ body: archive });
    });
    await gotoHarness(page);
    // Watches the running owner, reached through its module's URL.
    await bootOwner(page, { ...options, workerAssets: await sourceWorkerAssets(page) });
    const owner = page.workers()[0]!;
    const ts = cancel === 'close during TS disposal';
    if (ts) {
      const lock = JSON.parse(
        await readFile('tests/registry-locks/nocoi-pi-react/package-lock.json', 'utf8'),
      );
      const { version, integrity, bin } = lock.packages['node_modules/typescript'];
      await context.route('**/npm-registry/typescript', (route) => {
        const tarball = new URL(`typescript/-/typescript-${version}.tgz`, route.request().url())
          .href;
        return route.fulfill({
          json: {
            name: 'typescript',
            'dist-tags': { latest: version },
            versions: {
              [version]: { name: 'typescript', version, bin, dist: { tarball, integrity } },
            },
          },
        });
      });
      const installed = await execLine(page, `npm install typescript@${version}`);
      expect(installed.exit, installed.out).toBe(0);
      await page.evaluate(async (url) => {
        const fixture = (await import(/* @vite-ignore */ url)) as typeof Fixture;
        await fixture.currentSessionTools().typescript.reinitialize();
      }, sealedWorkbenchFixtureUrl);
    }
    const kernelUrl = `/@fs${process.cwd().replaceAll('\\', '/')}/packages/kernel/src/index.ts`;
    // Observe the real owner dispatch. A guest's console output can beat its launch RPC.
    const observed = await owner.evaluateHandle(async (url) => {
      const kernel: typeof import('../../packages/kernel/src/index.ts') = await import(
        /* @vite-ignore */ url
      );
      const dispatcher = kernel.getKernelDispatcher();
      const dispatch = dispatcher.dispatch.bind(dispatcher);
      const events: string[] = [];
      dispatcher.dispatch = (request, caller) => {
        const result = dispatch(request, caller);
        if (request.method === 'execSync') events.push(request.method);
        return result;
      };
      kernel.readKernelProcessSpec()!.stdio.ipc.addEventListener('message', ({ data }) => {
        const frame = data.payload?.frame;
        if (frame) events.push(frame.operation?.type ?? frame.message?.request?.type ?? frame.type);
      });
      // Playwright can miss an immediately terminated Worker.
      globalThis.Worker = new Proxy(Worker, {
        construct(target, args) {
          const worker = Reflect.construct(target, args);
          events.push('worker');
          return worker;
        },
      });
      // The browser's disk, slow from `hold` on: an install that saves its tree lets no process start.
      let slow = false;
      let release!: () => void;
      const saved = new Promise<void>((resolve) => {
        release = resolve;
      });
      const createWritable = FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable = async function (...args) {
        if (slow) await saved;
        return createWritable.apply(this, args);
      };
      const hold = () => {
        slow = true;
      };
      return { events, hold, release };
    }, kernelUrl);
    const release = () => observed.evaluate(({ release }) => release());
    const received = (event: string) =>
      expect.poll(() => observed.evaluate(({ events }) => [...events])).toContain(event);
    const shell = method === 'shell';
    const dirty = cancel === 'dirty close refused';
    const reopen = cancel.startsWith('close');
    const firstWorker = shell ? undefined : page.waitForEvent('worker');
    const session = await page.evaluateHandle(
      async ({ url, method, dirty }) => {
        const fixture = (await import(/* @vite-ignore */ url)) as typeof Fixture;
        const project = fixture.currentProject();
        const terminal = project.terminals.open();
        const installer = project.terminals.open();
        let transcript = '';
        terminal.attach((chunk) => {
          transcript += chunk;
        });
        let installed = '';
        installer.attach((chunk) => {
          installed += chunk;
        });
        return {
          project,
          terminal,
          installer,
          run: method === 'shell' ? undefined : terminal.run(`node parent.cjs ${method}`),
          doc: dirty ? await project.documents.open('/child.cjs') : undefined,
          tools: fixture.currentSessionTools(),
          output: () => transcript,
          installed: () => installed,
        };
      },
      { url: sealedWorkbenchFixtureUrl, method, dirty },
    );
    const output = () => session.evaluate(({ output }) => output());
    try {
      if (!shell) await expect.poll(output, { timeout: 30000 }).toContain('parent ready');
      const parent = await firstWorker;
      const stopped = new Promise<void>((resolve) => parent?.once('close', () => resolve()));
      const installing = session.evaluate(
        ({ installer }) => installer.run('npm install acorn@8.15.0').exited,
      );
      await Promise.race([
        blocked,
        installing.then((exit) => {
          throw new Error(`install exited early ${JSON.stringify(exit)}`);
        }),
      ]);
      await observed.evaluate(({ hold }) => hold());
      download();
      // Said once the tree stands; its mark waits for the disk.
      await expect
        .poll(() => session.evaluate(({ installed }) => installed()))
        .toContain('npm: installed');
      if (shell) {
        await session.evaluate(async (s) => {
          s.run = s.terminal.run('node child.cjs');
          await s.run.ready;
        });
      } else {
        await session.evaluate(({ terminal }) => terminal.write('go\n'));
        await received('execSync');
      }
      if (cancel === 'stop parent') {
        const stopping = session.evaluate(({ run }) => run!.stop());
        await stopped;
        await release();
        expect(await stopping).toEqual({ code: null, signal: 'SIGTERM' });
      } else if (cancel === 'stop run') {
        const stopping = session.evaluate(({ run }) => run!.stop());
        await received('pty:signal');
        await release();
        expect(await stopping).toEqual({ code: null, signal: 'SIGTERM' });
      } else if (dirty) {
        const refusal = await session.evaluate(async ({ project, doc }) => {
          doc!.replace('dirty');
          return project.close().then(
            () => 'closed',
            (error) => error.name,
          );
        });
        expect(refusal).toBe('DirtyProjectDocumentError');
        await release();
        expect(await session.evaluate(({ run }) => run!.exitCode)).toBe(0);
        await session.evaluate(({ doc }) => doc!.close({ dirty: 'discard' }));
      } else {
        const refresh = cancel === 'close during SCM refresh';
        const closing = await session.evaluateHandle(({ project, tools }, refresh) => {
          const pending = refresh ? tools.scm.refresh() : undefined;
          return { done: Promise.all([pending, project.close()]) };
        }, refresh);
        if (ts || refresh) await received('workbench:playground-session-tools-draining');
        await received(refresh ? 'scm:refresh' : ts ? 'ts:dispose' : 'close');
        await release();
        await closing.evaluate(async ({ done }) => {
          await done;
        });
        await closing.dispose();
      }
      const exit = await installing;
      if (!reopen) expect(exit.code).toBe(0);

      // A fresh caller and its sync child must both launch, including on same-root reopen.
      const result = await page.evaluate(
        async ({ url, options, reopen, method }) => {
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
              method === 'spawnSync'
                ? `node -e "process.exit(require('child_process').spawnSync(process.execPath,['next.cjs'],{stdio:'inherit'}).status)"`
                : `node -e "process.stdout.write(require('child_process').execSync('node next.cjs'))"`,
            );
            const code = await run.exitCode;
            await terminal.close();
            return { code, out: out.trim() };
          } finally {
            if (reopen) await project.close();
          }
        },
        { url: sealedWorkbenchFixtureUrl, options, reopen, method },
      );
      const events = await observed.evaluate(({ events }) => [...events]);
      expect(
        events.filter((e) => e === 'worker'),
        JSON.stringify(events),
      ).toHaveLength(shell ? 2 : dirty ? 4 : 3);
      // Node 24.16.0 on a terminal (tests/fixtures/pty.py, PTY_SESSION_ENV): the inherited
      // spawnSync child's console colours its boolean; execSync's captured bytes are plain.
      const next = dirty ? 'next true' : 'next false';
      expect(result).toEqual({
        code: 0,
        out: method === 'spawnSync' ? 'next \x1b[33mfalse\x1b[39m' : next,
      });
    } finally {
      download();
      await release();
      await observed.dispose();
      await session.dispose();
      await closeOwner(page);
    }
  });
}
