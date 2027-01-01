// Chromium, real OPFS: `toolchain.install()` in flight writes package-lock.json, a link (or not) to a file
// with a pending op; then `restart()` / `dispose()`, the real `stopOwner`. What the embedder, the page and
// the Worker's own error events see. `later`: one more op after the read's barrier, so the Worker outlives
// the refusal; `leak`: the control, a rejection left unhandled there on purpose is seen.
// For `../replica-close-rejects-reads-behind-a-pending-op.md`. From the repository root:
//   cp docs/backlog/vfs/reference/replica-close-stop-browser.probe.ts tests/no-coi/e02-stop.spec.ts
//   cp docs/backlog/vfs/reference/replica-close-stop-browser-worker.probe.ts tests/no-coi/fixtures/e02-stop-worker.ts
//   pnpm test:no-coi e02-stop --repeat-each=5; rm tests/no-coi/e02-stop.spec.ts tests/no-coi/fixtures/e02-stop-worker.ts
import { registryLock } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';
const root = process.cwd().replaceAll('\\', '/');
for (const end of ['restart', 'dispose'])
  for (const kase of [
    'link+pending',
    'link+pending+later',
    'link+pending+later+leak',
    'direct+pending',
    'direct+pending+later',
  ])
    test(`e02 ${end} ${kase}`, async ({ page }) => {
      test.setTimeout(150_000);
      const consoled: string[] = [];
      page.on('console', (m) => consoled.push(`${m.type()}: ${m.text()}`.slice(0, 300)));
      page.on('pageerror', (e) => consoled.push(`pageerror: ${e.message}`));
      await page.goto('/no-coi-harness.html');
      const result = await page.evaluate(
        async ({ root, end, kase, lock }) => {
          const link = kase.startsWith('link');
          const id = `${end}-${kase}`;
          const events: {
            worker: string;
            kind: string;
            detail: unknown;
            at: number;
            afterStop: boolean;
          }[] = [];
          let inflight!: () => void;
          const flying = new Promise<void>((r) => {
            inflight = r;
          });
          new BroadcastChannel(`e02:${id}`).onmessage = ({ data }) => {
            events.push(data);
            if (data.kind === 'inflight') inflight();
          };
          const rejections: string[] = [];
          addEventListener('unhandledrejection', (e) => rejections.push(String(e.reason)));
          const q = new URLSearchParams({
            id,
            at: '/p/package-lock.json',
            pending: link ? '/real/lock.json' : '/p/package-lock.json',
            ...(kase.includes('later') ? { later: '1' } : {}),
            ...(kase.includes('leak') ? { leak: '1' } : {}),
          });
          const sdk = await import(`/@fs${root}/packages/rifty/src/index.ts`);
          const open = (worker: string) =>
            sdk.createSandbox({
              requireCrossOriginIsolation: false,
              skipServiceWorker: true,
              storage: { namespace: `e02-${id.replaceAll('+', '-')}`, persistence: 'required' },
              // The Worker runs from sources, thousands of modules: past the default its program failed to load.
              startupTimeoutMs: 120_000,
              toolchain: { workerUrl: worker },
            });
          // `z`: a URL ending in `.json` is a JSON module to Vite.
          const sandbox = await open(
            `/@fs${root}/tests/no-coi/fixtures/e02-stop-worker.ts?${q}&z=1`,
          );
          const late = (p: Promise<unknown>, ms: number) =>
            Promise.race([
              p.then(
                (v) => `resolved ${JSON.stringify(v)?.slice(0, 200)}`,
                (e) => `rejected ${e?.name}: ${e?.message}`,
              ),
              new Promise((r) => setTimeout(r, ms, 'HANGS')),
            ]);
          await sandbox.fs.writeFile(
            '/p/package.json',
            JSON.stringify({ name: 'p', dependencies: { nanoid: '3.3.18' } }),
          );
          // One space of indent: the installer writes it again in package.json's layout.
          const text = JSON.stringify(JSON.parse(lock!), null, 1);
          await sandbox.fs.mkdir('/real', { recursive: true });
          await sandbox.fs.writeFile(link ? '/real/lock.json' : '/p/package-lock.json', text);
          const made = await sandbox.runtime.eval(
            link ? `require('fs').symlinkSync('/real/lock.json', '/p/package-lock.json');` : '1',
          );
          if (!made.ok) throw new Error(`setup: ${JSON.stringify(made)}`);
          await sandbox.runtime.flush?.();
          const install = late(
            sandbox.toolchain.install({ cwd: '/p', registryUrl: '/npm-registry' }),
            90_000,
          );
          const first = await Promise.race([flying.then(() => 'inflight'), install]);
          const from = performance.now();
          let stoppedMs = -1;
          const ended = late(
            Promise.resolve(
              end === 'restart' ? sandbox.restart({ preview: { src: '' } }) : sandbox.dispose(),
            ),
            45_000,
          ).then((r) => {
            stoppedMs = Math.round(performance.now() - from);
            return r;
          });
          const out = { first, ended: await ended, install: await install };
          await new Promise((r) => setTimeout(r, 1500));
          if (end === 'restart') await sandbox.dispose();
          // What the next opening reads.
          const again = await open(
            `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          );
          const target = await again.fs
            .readFile(link ? '/real/lock.json' : '/p/package-lock.json', 'utf8')
            .then(
              (t: string) => `${t.length} bytes ${t.slice(0, 12)}`,
              (e: Error) => String(e),
            );
          await again.dispose();
          return { ...out, stoppedMs, target, events, rejections };
        },
        { root, end, kase, lock: registryLock('nocoi-nanoid') },
      );
      console.log(`E02 ${end} ${kase}\n${JSON.stringify({ ...result, consoled }, null, 1)}`);
      expect(result.first).toBe('inflight');
      // The stopped Worker's; `restart()` opened another.
      const own = result.events.filter((e) => e.worker === result.events[0]?.worker);
      const of = (kind: string) => own.filter((e) => e.kind === kind).map((e) => e.detail);
      const all = (kind: string) =>
        result.events.filter((e) => e.kind === kind).map((e) => e.detail);
      if (kase.startsWith('link')) {
        // At the barrier before the stop, still there at the close: no answer before it.
        expect(own).toContainEqual(
          expect.objectContaining({
            kind: 'barrier',
            detail: '/real/lock.json: waits',
            afterStop: false,
          }),
        );
        const closed = own.findIndex((e) => e.kind === 'closeAll');
        expect(closed).toBeGreaterThan(-1);
        expect(own.slice(0, closed).map((e) => e.kind)).not.toContain('native read');
      }
      if (kase === 'link+pending') expect(of('native read')).toEqual([]);
      // The pending op is saved; the installer's text only where its write came before the stop.
      expect(result.target).toMatch(kase.startsWith('link') ? /^2 bytes {}/ : /^726 bytes /);
      if (kase.startsWith('link') && kase.includes('later')) {
        expect(of('native read')).toEqual(['/p/package-lock.json EPERM OPFS replica is closed']);
        expect(of('installer writeFile')).toEqual([
          'RIFTY_PROCESS_EXIT this process died of a signal',
        ]);
      }
      // Nothing of it outside: what the embedder's calls settle with, the page, what the Worker posts.
      expect(result.install).toBe('rejected WorkerTerminated: Worker was disposed');
      expect(result.ended).toContain('resolved {"unflushedWrites":false');
      expect(result.rejections).toEqual([]);
      expect(consoled.filter((line) => !line.startsWith('debug: [vite]'))).toEqual([]);
      for (const post of of('post')) expect(post).toContain('{"type":"fs-result"');
      expect(all('error')).toEqual(
        kase.includes('leak') ? ['Uncaught Error: e02 control leak'] : [],
      );
      expect(all('unhandledrejection')).toEqual(
        kase.includes('leak') ? ['Error: e02 control leak'] : [],
      );
    });
