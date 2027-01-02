// Probe, not a lane row: another installed project's node_modules copied over an installed project's own, then the project
// closed and opened (Workbench, COI). Copy to tests/browser-unit/, run `OPEN_OUT=<file> pnpm exec playwright test --config
// playwright.browser-unit.config.ts <it>`; `head.txt` at e73c33069d, `main.txt` at ed02364895.
import { appendFileSync } from 'node:fs';
import { test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';
const CASES = [
  ['terminal', 'cp -r a/node_modules/. node_modules', false],
  ['execSync', 'cp -r a/node_modules/. node_modules', false],
  ['spawn', 'cp -r a/node_modules/. node_modules', false],
  ['terminal', 'cp -rp a/node_modules/. node_modules', false],
  ['terminal', 'cp -rp a/node_modules/. node_modules', true],
  ['execSync', 'cp -rp a/node_modules/. node_modules', false],
  ['spawn', 'cp -rp a/node_modules/. node_modules', false],
  ['terminal', 'cp -r a/node_modules .', false],
  ['execSync', 'cp -r a/node_modules .', false],
  ['spawn', 'cp -r a/node_modules .', false],
  ['cpSync', "'a/node_modules', 'node_modules', { recursive: true }", false],
  ['promises.cp', "'a/node_modules', 'node_modules', { recursive: true }", false],
] as const;
const PROBE = `const cp=require('child_process'),[,,how,line]=process.argv;
if(how==='execSync'){try{cp.execSync(line,{stdio:'pipe'});console.log('exit 0')}catch(e){console.log('exit '+e.status+' '+String(e.stderr).trim().split('\\n')[0].slice(0,120))}}
else if(/cp/.test(how)){const fs=require('fs'),o=eval('['+line+']');Promise.resolve().then(()=>how==='cpSync'?fs.cpSync(...o):fs.promises.cp(...o)).then(()=>console.log('ok'),e=>console.log(e.code))}
else{const[c,...a]=line.split(' ');let err='';const p=cp.spawn(c,a);p.stderr.on('data',d=>err+=d);p.on('close',s=>console.log('exit '+s+' '+err.trim().split('\\n')[0].slice(0,120)))}`;
test('open after cp', async ({ page }) => {
  test.setTimeout(600_000);
  await gotoHarness(page);
  let requests: string[] = [];
  await page.exposeFunction('probeRequests', () => {
    const r = requests;
    requests = [];
    return r.length;
  });
  page.context().on('request', (r) => {
    if (/npm-registry|\.tgz/.test(r.url())) requests.push(r.url());
  });
  const rows = await page.evaluate(
    async ({ files, cases }) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const taken = () =>
        (globalThis as unknown as { probeRequests(): Promise<number> }).probeRequests();
      const { openWorkbench, projects } = await load('/src/browser-unit/workbench-public-entry.ts');
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const rows: string[] = [];
      let n = 0;
      for (const [how, line, installOnRun] of cases) {
        const workbench = await openWorkbench({
          deployment: {
            ...assets,
            serviceWorker: { url: '/sw.js', scope: '/' },
            previewProbeTimeoutMs: 60_000,
          },
          packageAcquisition: {
            registryUrl: '/npm-registry',
            ...(installOnRun ? { installOnRun: true } : {}),
          },
          storage: { persistence: 'ephemeral' },
        });
        const health: string[] = [];
        workbench.health.subscribe?.(() =>
          health.push(JSON.stringify(workbench.health.snapshot()).slice(0, 200)),
        );
        try {
          const def = projects.vite({ id: `open-rp-${n++}`, viteVersion: '7.3.6', files });
          let session = await workbench.openProject(def);
          const typed = async (text: string) => {
            const t = session.terminals.open();
            let o = '';
            const d = t.attach((c: string) => {
              o += c;
            });
            const { code } = await t.run(text).exited;
            d();
            await t.close();
            return { code, o: o.replaceAll('\r', '').trim() };
          };
          const look = async () => {
            const l = (
              await typed(
                "grep -c OTHER node_modules/picocolors/picocolors.js; ls node_modules | grep -c '^mine$'; ls -a node_modules | grep -c rifty-install-stamp",
              )
            ).o.split('\n');
            return `line edited in the source: ${l[0]}, package only the source had: ${l[1]}, record: ${l[2]}`;
          };
          await typed(
            'npm install > /dev/null 2>&1; mkdir a; cp package.json package-lock.json a/; (cd a && npm install > /dev/null 2>&1)',
          );
          await typed(
            "echo '// OTHER' >> a/node_modules/picocolors/picocolors.js; mkdir a/node_modules/mine; echo '{}' > a/node_modules/mine/package.json",
          );
          const source = (await typed('ls -a a/node_modules | grep -c rifty-install-stamp')).o;
          rows.push(
            `## ${how}: ${line}${installOnRun ? ' (installOnRun)' : ''} [record in the source ${source}]`,
          );
          const r =
            how === 'terminal' ? await typed(line) : await typed(`node probe.cjs ${how} "${line}"`);
          rows.push(
            `copy: ${how === 'terminal' ? `exit ${r.code} ` : ''}${r.o.split('\n').at(-1)!.slice(0, 150)}`,
            `after the copy: ${await look()}`,
          );
          await session.close();
          await taken();
          health.length = 0;
          session = await workbench.openProject(def);
          rows.push(
            `opened, registry requests ${await taken()}, health ${health.length ? health.join(' ') : 'unchanged'}`,
            `after opening: ${await look()}`,
          );
          {
            const run = session.run();
            let out = '';
            run.terminal.attach((c: string) => {
              out += c;
            });
            const end = await Promise.race([
              run.ready.then(() => 'ready'),
              run.exited.then((e: unknown) => JSON.stringify(e)),
            ]);
            await run.close();
            rows.push(
              `Run: ${end}; its lines: ${JSON.stringify(
                out
                  .replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g'), '')
                  .split(/\r?\n/)
                  .filter(Boolean),
              )}`,
              `after Run: ${await look()}`,
            );
          }
          await session.close();
        } catch (e) {
          rows.push(`error ${String(e).slice(0, 300)}`);
        } finally {
          await workbench.close();
        }
      }
      return rows;
    },
    {
      files: {
        '/index.html': 'x',
        '/probe.cjs': PROBE,
        ...registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
      },
      cases: CASES,
    },
  );
  appendFileSync(process.env.OPEN_OUT!, `${rows.join('\n')}\n`);
});
