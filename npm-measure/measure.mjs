import { execFile, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { loadavg } from 'node:os';
import { profiler } from './profiler.mjs';
const W = process.env.W;
const require = createRequire(`${W}/package.json`);
const { chromium } = require('@playwright/test');
const T = process.env.TMPDIR;
const out = process.env.OUT;
const nest = JSON.parse(readFileSync(new URL('./nest.json', import.meta.url), 'utf8'));
const { dependencies, devDependencies } = nest;
const projects = {
  jest: { pkg: { name: 'app', version: '1.0.0' }, cold: 'install -D jest' },
  nest: {
    pkg: { name: 'nest', version: '0.0.1', type: 'module', dependencies, devDependencies },
    cold: 'install',
  },
};
const S = process.env.SCRIPTS === '1' ? '' : ' --ignore-scripts';
const note = (r) => {
  r.load = loadavg()[0].toFixed(0);
  console.log(JSON.stringify(r));
  appendFileSync(out, `${JSON.stringify(r)}\n`);
};
const steps = (p) => [
  ['cold', p.cold],
  ['repeat', 'install'],
  ['ci', 'ci', 'rm -rf node_modules'],
];
function node(name) {
  const p = projects[name];
  const root = mkdtempSync(`${T}/node-`);
  const cwd = `${root}/p`;
  mkdirSync(cwd);
  writeFileSync(`${cwd}/package.json`, JSON.stringify(p.pkg));
  for (const [step, cmd, before] of steps(p)) {
    if (before) spawnSync(before, { cwd, shell: true });
    const t = performance.now();
    const r = spawnSync(
      'node',
      [
        process.env.NPM_JS,
        ...(cmd + S).split(' '),
        '--cache',
        `${root}/cache`,
        '--registry',
        'http://127.0.0.1:5861/',
      ],
      { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root } },
    );
    note({
      side: 'node',
      name,
      step,
      s: +((performance.now() - t) / 1000).toFixed(1),
      exit: r.status,
      tail: (r.stdout + r.stderr).trim().slice(-200),
    });
  }
  rmSync(root, { recursive: true, force: true });
}
const PROF = process.env.PROF;
/** Peak resident memory of the browser's processes. */
function memory() {
  let peak = 0;
  const timer = setInterval(
    () =>
      execFile('ps', ['-eo', 'rss,args'], { maxBuffer: 1 << 26 }, (_e, out = '') => {
        let sum = 0;
        for (const l of out.split('\n'))
          if (/chrom|headless_shell/.test(l)) sum += Number.parseInt(l, 10);
        peak = Math.max(peak, sum);
      }),
    400,
  );
  return () => {
    clearInterval(timer);
    return Math.round(peak / 1024);
  };
}
/** npm --timing of the last run, without the per-package timers. */
const TIMERS = `node -e "const fs=require('fs'),d=process.env.HOME+'/.npm/_logs/';const f=fs.readdirSync(d).filter(f=>f.includes('timing')).sort().pop();const t=JSON.parse(fs.readFileSync(d+f,'utf8')).timers;console.log('TIMERS '+Object.entries(t).filter(([k])=>!/node_modules|command:|config:|npm:/.test(k)).map(([k,v])=>k+'='+Math.round(v)).join(' ')+' SNER')"`;
async function guest(side, name) {
  const p = projects[name];
  const port = process.env.VARIANT === 'after' ? 5864 : 5863;
  let page;
  const b = await chromium.launch({
    headless: true,
    args: PROF ? ['--remote-debugging-port=9377'] : [],
  });
  try {
    page = await (await b.newContext()).newPage();
    await page.addInitScript(() => {
      const seen = {
        commits: 0,
        rewrites: 0,
        merges: 0,
        mb: 0,
        rewrittenMb: 0,
        maxSegments: 0,
        peakDiskMb: 0,
      };
      window.replicaSeen = seen;
      new BroadcastChannel('replica-measure').onmessage = ({ data }) => {
        const mb = data.bytes / 1e6;
        seen.commits++;
        seen.mb += mb;
        if (data.base) {
          seen.rewrites++;
          seen.rewrittenMb += mb;
        } else if (data.segments <= data.was) seen.merges++;
        seen.maxSegments = Math.max(seen.maxSegments, data.segments);
      };
      setInterval(async () => {
        const { usage } = await navigator.storage.estimate();
        seen.peakDiskMb = Math.max(seen.peakDiskMb, usage / 1e6);
      }, 250);
    });
    await page.goto(`http://localhost:${port}/?preset=cli-report`);
    await page.waitForFunction(
      () =>
        document.querySelector('.rf-app[data-workspace-owner="workspace"]') &&
        !document.querySelector('[data-testid="launcher"]'),
      undefined,
      { timeout: 150_000 },
    );
    await page.getByRole('button', { name: 'New terminal' }).click();
    const slot = page.locator('.rf-terminal-slot[data-active="true"]');
    const prompt = () =>
      page.waitForFunction(
        () =>
          />\s*$/.test(
            document
              .querySelector(
                '.rf-terminal-slot[data-active="true"] [data-testid="terminal-buffer"]',
              )
              ?.getAttribute('data-terminal-buffer') ?? '',
          ),
        undefined,
        { timeout: 120_000 },
      );
    await page.waitForTimeout(4000);
    let n = 0;
    const run = async (line, timeout = 600_000) => {
      const tag = `E${++n}x`;
      await prompt();
      await slot.locator('[data-testid="terminal"]').click();
      await slot.locator('textarea').first().focus();
      await page.keyboard.insertText(`${line} && echo "${tag}"0E || echo "${tag}"1E`);
      const t = performance.now();
      await page.keyboard.press('Enter');
      const h = await page.waitForFunction(
        (tag) => {
          const t =
            document
              .querySelector(
                '.rf-terminal-slot[data-active="true"] [data-testid="terminal-buffer"]',
              )
              ?.getAttribute('data-terminal-buffer') ?? '';
          const m = new RegExp(`${tag}(\\d+)E`).exec(t);
          return m && { exit: Number(m[1]), text: t.slice(-6000) };
        },
        tag,
        { timeout, polling: 50 },
      );
      return { ms: performance.now() - t, ...(await h.jsonValue()) };
    };
    await run(`mkdir w && cd w && echo '${JSON.stringify(p.pkg)}' > package.json`, 120_000);
    const v = await run(side === 'ours' ? 'node --version' : 'npm --version', 60_000);
    note({
      side,
      name,
      step: 'boot',
      s: +(v.ms / 1000).toFixed(1),
      exit: v.exit,
      tail: v.text.slice(-60),
    });
    for (const [step, cmd, before] of steps(p)) {
      if (before) await run(before);
      const peak = memory();
      await page.evaluate(() => {
        for (const k of Object.keys(window.replicaSeen)) window.replicaSeen[k] = 0;
      });
      const stop = PROF && step !== 'repeat' ? await profiler(9377) : undefined;
      const r = await run(`npm ${cmd}${S}${PROF && side === 'original' ? ' --timing' : ''}`);
      const mb = peak();
      if (stop) writeFileSync(`${PROF}/${side}-${name}-${step}.json`, JSON.stringify(await stop()));
      if (PROF && side === 'original') {
        const t = await run(TIMERS, 60_000);
        note({ side, name, step, timers: t.text.slice(t.text.lastIndexOf('TIMERS ')) });
      }
      // The tail of the drain belongs to the install too.
      await page.waitForTimeout(8000);
      const replica = await page.evaluate(() =>
        Object.fromEntries(Object.entries(window.replicaSeen).map(([k, v]) => [k, Math.round(v)])),
      );
      note({
        variant: process.env.VARIANT,
        side,
        name,
        step,
        replica,
        s: +(r.ms / 1000).toFixed(1),
        mb,
        exit: r.exit,
        tail: r.text.replace(/\s+/g, ' ').slice(-260),
      });
    }
    // The main case: the installed project is open, one file is saved 200 times, five rebuilds.
    const day = readFileSync(new URL('./day.cjs', import.meta.url), 'utf8')
      .replace(/\n\s*/g, ' ')
      .replaceAll("'", '"');
    await run(`echo '${day}' > day.cjs`);
    await page.evaluate(() => {
      for (const k of Object.keys(window.replicaSeen)) window.replicaSeen[k] = 0;
    });
    const d = await run('node day.cjs');
    await page.waitForTimeout(3000);
    note({
      variant: process.env.VARIANT,
      side,
      name,
      step: 'day',
      exit: d.exit,
      replica: await page.evaluate(() =>
        Object.fromEntries(
          Object.entries(window.replicaSeen).map(([k, v]) => [k, Math.round(v * 10) / 10]),
        ),
      ),
      day: d.text.slice(d.text.lastIndexOf('DAY ')).slice(0, 300),
    });
  } catch (e) {
    const screen = await page
      ?.evaluate(() =>
        [...document.querySelectorAll('.rf-terminal-slot')].map((x) => [
          x.dataset.active,
          x
            .querySelector('[data-testid="terminal-buffer"]')
            ?.getAttribute('data-terminal-buffer')
            ?.slice(-500),
        ]),
      )
      .catch(String);
    await page?.screenshot({ path: `${W}/profile/${side}-${name}-error.png` }).catch(() => {});
    note({ side, name, step: 'ERR', tail: String(e).slice(0, 600), screen });
  } finally {
    await b.close();
  }
}
for (let i = 0; i < Number(process.env.ROUNDS ?? 1); i++)
  for (const name of (process.env.NAMES ?? 'jest,nest').split(','))
    for (const side of (process.env.SIDES ?? 'node,ours,original').split(','))
      side === 'node' ? node(name) : await guest(side, name);
