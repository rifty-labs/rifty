// The installer's skip over a link whose target is not saved (`isPersistenceClean(link)` answers clean):
// what the next opening reads, what `flush` reports; the same by the direct path.
// For `../replica-close-rejects-reads-behind-a-pending-op.md`. A vitest file of the workbench package:
//   cp docs/backlog/vfs/reference/replica-clean-link-skip.probe.ts packages/workbench/src/workers/e02-clean.probe.test.ts
//   pnpm exec vitest run packages/workbench/src/workers/e02-clean.probe.test.ts; rm packages/workbench/src/workers/e02-clean.probe.test.ts
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { expect, it, vi } from 'vitest';
import { nativeReplica } from './native-replica.test-fixture.ts';
import { createNoCoiInstallContext } from './no-coi-install-context.ts';
const B = (t: string) => new TextEncoder().encode(t);
const T = (b: Uint8Array) => new TextDecoder().decode(b);
const settle = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e) => `REJECT ${e.code ?? e.name} ${e.message}`,
  );
type Fs = Awaited<ReturnType<typeof installOpfsFs>>['fsSync'];
let fail = false;
let hold: Promise<void> | undefined;
const CASES: [string, string, (fs: Fs) => void | Promise<void>, string][] = [
  [
    'write: pending, same bytes as installer',
    'w',
    (fs) => fs.writeFileSync('/t/f', B('new')),
    'new',
  ],
  ['write: pending, other bytes', 'w', (fs) => fs.writeFileSync('/t/f', B('zzz')), 'new'],
  [
    'write: pending, back to the saved bytes',
    'w',
    (fs) => {
      fs.writeFileSync('/t/f', B('zzz'));
      fs.writeFileSync('/t/f', B('old'));
    },
    'old',
  ],
  [
    'write: pending, target removed and made again',
    'w',
    (fs) => {
      fs.rmSync('/t/f', {});
      fs.writeFileSync('/t/f', B('new'));
    },
    'new',
  ],
  [
    'write: save of target FAILED, same bytes',
    'w',
    async (fs) => {
      fail = true;
      fs.writeFileSync('/t/f', B('new'));
      await fs.flush();
      fail = false;
    },
    'new',
  ],
  [
    'write: save of target FAILED, back to saved bytes',
    'w',
    async (fs) => {
      fail = true;
      fs.writeFileSync('/t/f', B('zzz'));
      await fs.flush();
      fail = false;
      fs.writeFileSync('/t/f', B('old'));
    },
    'old',
  ],
  ['mkdir: pending mkdir', 'm', (fs) => fs.mkdirSync('/t/d', { recursive: true }), ''],
  [
    'mkdir: pending rm + mkdir',
    'm',
    (fs) => {
      fs.rmSync('/t/d', { recursive: true });
      fs.mkdirSync('/t/d', { recursive: true });
    },
    '',
  ],
  [
    'mkdir: FAILED save of rm + mkdir',
    'm',
    async (fs) => {
      fail = true;
      fs.rmSync('/t/d', { recursive: true });
      fs.mkdirSync('/t/d', { recursive: true });
      await fs.flush();
      fail = false;
    },
    '',
  ],
  [
    'write: pending past the barrier bound, same bytes',
    'w',
    (fs) => {
      hold = new Promise((r) => setTimeout(r, 400));
      fs.writeFileSync('/t/f', B('new'));
    },
    'new',
  ],
];
for (const via of ['link', 'direct'])
  for (const [name, kind, dirty, data] of CASES)
    it(`${via} ${name}`, async () => {
      fail = false;
      hold = undefined;
      const native = nativeReplica(async (step) => {
        if (step === 'segment.write') {
          await hold;
          if (fail) throw new DOMException('full', 'QuotaExceededError');
        }
      });
      const { fsSync } = await installOpfsFs(native, { layout: 'replica', ioReportTimeoutMs: 100 });
      fsSync.mkdirSync('/t/d', { recursive: true });
      fsSync.writeFileSync('/t/d/inner', B('i'));
      fsSync.writeFileSync('/t/f', B('old'));
      fsSync.mkdirSync('/p', { recursive: true });
      fsSync.symlinkSync('/t/f', '/p/lf');
      fsSync.symlinkSync('/t/d', '/p/ld');
      await fsSync.flush();
      const context = createNoCoiInstallContext();
      const { installerVfs } = await context.installClaims(
        () => import('./no-coi-install-claims.ts'),
      );
      await dirty(fsSync);
      const at =
        via === 'link' ? (kind === 'w' ? '/p/lf' : '/p/ld') : kind === 'w' ? '/t/f' : '/t/d';
      const clean = fsSync.isPersistenceClean(at);
      const call = await settle(
        kind === 'w'
          ? installerVfs.writeFile(at, B(data))
          : installerVfs.mkdir(at, { recursive: true }),
      );
      const report = await fsSync.flush();
      await hold;
      await fsSync.fence();
      const see = (fs: Fs) =>
        JSON.stringify([
          T(fs.readFileBytesSync('/t/f')),
          fs.readdirSync('/t/d').map((d) => d.name),
        ]);
      const live = see(fsSync);
      const last = await fsSync.flush();
      fsSync.closeAll();
      await new Promise((r) => setTimeout(r, 30));
      const again = await installOpfsFs(native, { layout: 'replica' });
      const saved = see(again.fsSync);
      again.fsSync.closeAll();
      console.log(
        `CLEAN ${via} | ${name} | clean=${clean} | call=${call} | report total=${report.total}, later ${last.total} | live=${live} saved=${saved} | ${live === saved ? 'INTACT' : last.total ? 'DIFFERS, reported' : 'LOST SILENTLY'}`,
      );
      expect(call).toBe('ok');
      expect(clean).toBe(via === 'link');
      // Saved, or reported.
      if (name.startsWith('mkdir: FAILED')) expect(last.total).toBeGreaterThan(0);
      else expect({ saved, total: last.total }).toEqual({ saved: live, total: 0 });
      vi.unstubAllGlobals();
    });
