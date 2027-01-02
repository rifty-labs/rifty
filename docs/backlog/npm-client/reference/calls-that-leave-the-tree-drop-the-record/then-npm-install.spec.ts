// Probe, not a lane row. Copy to tests/browser-unit/, run `PROBE_OUT=<file> pnpm exec playwright test --config
// playwright.browser-unit.config.ts <it>`: a COI Workbench, a Vite 7.3.6 project installed at its first open, a mark in
// its tree (an edit in `picocolors`, `node_modules/mine.txt`), one state made in the terminal, the project opened again
// after a page load; `PROBE_THEN`: a command typed after the open (`npm install`), `PROBE_ONLY`: the states by index.
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

const PJ = `node -e "const j=JSON.parse(fs.readFileSync('package.json','utf8'));`;
const STATES: Readonly<Record<string, string>> = {
  'control: nothing': 'true',
  'record removed': 'rm node_modules/.rifty-install-stamp.json',
  'package.json: a field added': `${PJ}j.description='x';fs.writeFileSync('package.json',JSON.stringify(j,null,2))"`,
  'package.json: a dependency the tree has (picocolors)': `${PJ}j.dependencies={...j.dependencies,picocolors:'^1.1.1'};fs.writeFileSync('package.json',JSON.stringify(j,null,2))"`,
  'package.json: a dependency the tree lacks (cross-env)': `${PJ}j.dependencies={...j.dependencies,'cross-env':'10.1.0'};fs.writeFileSync('package.json',JSON.stringify(j,null,2))"`,
  'package-lock.json: same content, other bytes': `node -e "fs.writeFileSync('package-lock.json',JSON.stringify(JSON.parse(fs.readFileSync('package-lock.json','utf8'))))"`,
  'a package removed (rm -rf node_modules/picocolors)': 'rm -rf node_modules/picocolors',
  'node_modules removed': 'rm -rf node_modules',
  'node_modules emptied, dot entries stay (rm -rf node_modules/*)': 'rm -rf node_modules/*',
  'node_modules removed, made empty': 'rm -rf node_modules && mkdir node_modules',
  'mkdir -p node_modules': 'mkdir -p node_modules',
  'copied back (cp -r node_modules /tmp/nm; rm; cp -r back)':
    'cp -r node_modules /tmp/nm && rm -rf node_modules && cp -r /tmp/nm node_modules',
  'npm install cross-env@10.1.0 in the terminal, page reloaded at its first line': 'CUT',
};
const MARK =
  "echo '// user edit' >> node_modules/picocolors/picocolors.js; echo mine > node_modules/mine.txt";
const LOOK = `node -e "
const r=(p)=>{try{return fs.readFileSync(p,'utf8')}catch(e){return null}};
const s=r('node_modules/.rifty-install-stamp.json');
const load=(n)=>{try{require(require.resolve(n,{paths:[process.cwd()]}));return 'loads'}catch(e){return e.code||e.message.slice(0,60)}};
let eb;try{eb=require(require.resolve('esbuild',{paths:[process.cwd()]})).transformSync('let a = 1').code.length>0?'runs':'?'}catch(e){eb=(e.code||'')+' '+e.message.slice(0,80)}
console.log(JSON.stringify({edit:(r('node_modules/picocolors/picocolors.js')||'').includes('user edit'),mine:r('node_modules/mine.txt')!==null,
record:s===null?'absent':(JSON.parse(s).durability||'trusted'),npmRecord:r('node_modules/.package-lock.json')!==null,
picocolors:load('picocolors'),crossEnv:load('cross-env/package.json'),esbuild:eb,
entries:(()=>{try{return fs.readdirSync('node_modules').length}catch(e){return e.code}})()}))"`;

test('the tree at an open, state by state', async ({ page }) => {
  test.setTimeout(1_800_000);
  const lines: string[] = [`variant ${process.env.PROBE_VARIANT ?? 'main'}`];
  const lock = registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev');
  const stamp = Date.now().toString(36);
  for (const [i, [name, call]] of Object.entries(STATES).entries()) {
    if (process.env.PROBE_ONLY && !process.env.PROBE_ONLY.split(',').includes(String(i))) continue;
    const id = `ot-${stamp}-${i}`;
    await gotoHarness(page);
    const run = (phase: 'before' | 'after') =>
      page.evaluate(
        async ({ lock, call, id, MARK, LOOK, phase, then }) => {
          const load = (url: string) => import(/* @vite-ignore */ url);
          const {
            openWorkbench,
            projects,
          }: typeof import('../../packages/workbench/src/index.ts') = await load(
            '/src/browser-unit/workbench-public-entry.ts',
          );
          const { workbenchViteHostAssets: assets } = await load(
            '/src/browser-unit/workbench-vite-host-assets.ts',
          );
          const workbench = await openWorkbench({
            deployment: { ...assets, serviceWorker: { url: '/sw.js', scope: '/' } },
            packageAcquisition: { registryUrl: '/npm-registry' },
            storage: { persistence: 'required', namespace: id },
          });
          const definition = projects.vite({
            id,
            viteVersion: '7.3.6',
            files: { '/index.html': '<h1>opened</h1>', ...lock },
          });
          const t0 = performance.now();
          const session = await workbench.openProject(definition);
          const openMs = Math.round(performance.now() - t0);
          const typed = async (line: string) => {
            const terminal = session.terminals.open();
            let text = '';
            const detach = terminal.attach((chunk) => {
              text += chunk;
            });
            const { code } = await terminal.run(line).exited;
            detach();
            await terminal.close();
            return { code, text: text.trim() };
          };
          const health = () => {
            const h = workbench.health.snapshot();
            const issue = h.issues.find((x: { scope: string }) => x.scope === 'packages') as
              | { summary: string }
              | undefined;
            return `${h.disposition}${issue ? ` "${issue.summary.slice(0, 220)}"` : ''}`;
          };
          const look = async () => (await typed(LOOK)).text.split('\n').at(-1);
          if (phase === 'after') {
            const looked = await look();
            const h = health();
            const build = await typed('npx vite build');
            let out = `opened again (${openMs} ms): ${looked} | health ${h} | vite build: exit ${build.code} ${JSON.stringify(build.text.split('\n').at(-1)?.slice(0, 120))}`;
            if (then) {
              const done = await typed(then);
              out += `\n${then} -> exit ${done.code} ${JSON.stringify(done.text.split('\n').at(-1)?.slice(0, 100))}: ${await look()}`;
            }
            await workbench.close();
            return out;
          }
          const first = `first open (${openMs} ms): ${health()}`;
          await typed(MARK);
          const marked = `marked: ${await look()}`;
          if (call === 'CUT') {
            const terminal = session.terminals.open();
            await new Promise<void>((resolve) => {
              terminal.attach((chunk) => {
                if (chunk.includes('npm')) resolve();
              });
              terminal.run('npm install cross-env@10.1.0');
            });
            // The page goes now: no close, as a closed tab.
            return `${first}\n${marked}\ncut: at the first line of npm install`;
          }
          const { code, text } = await typed(call);
          const made = `${call} -> exit ${code}${text ? ` ${JSON.stringify(text.slice(0, 160))}` : ''}: ${await look()}`;
          await session.close();
          await workbench.close();
          return `${first}\n${marked}\n${made}`;
        },
        { lock, call, id, MARK, LOOK, phase, then: process.env.PROBE_THEN ?? '' },
      );
    lines.push(`## ${name}`, await run('before'));
    if (call === 'CUT') await page.goto('about:blank');
    await gotoHarness(page);
    lines.push(await run('after'));
    writeFileSync(process.env.PROBE_OUT!, `${lines.join('\n')}\n`);
  }
  expect(lines.length).toBeGreaterThan(1);
});
