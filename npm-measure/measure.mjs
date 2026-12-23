import { spawnSync } from 'node:child_process';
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
const W = process.env.W,
  require = createRequire(W + '/package.json');
const { chromium } = require('@playwright/test');
const T = process.env.TMPDIR,
  out = process.env.OUT;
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
  appendFileSync(out, JSON.stringify(r) + '\n');
};
const steps = (p) => [
  ['cold', p.cold],
  ['repeat', 'install'],
  ['ci', 'ci', 'rm -rf node_modules'],
];
function node(name) {
  const p = projects[name],
    root = mkdtempSync(T + '/node-'),
    cwd = root + '/p';
  mkdirSync(cwd);
  writeFileSync(cwd + '/package.json', JSON.stringify(p.pkg));
  for (const [step, cmd, before] of steps(p)) {
    if (before) spawnSync(before, { cwd, shell: true });
    const t = performance.now();
    const r = spawnSync(
      'node',
      [
        process.env.NPM_JS,
        ...(cmd + S).split(' '),
        '--cache',
        root + '/cache',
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
async function guest(side, name) {
  const p = projects[name],
    port = side === 'ours' ? 5863 : 5864;
  const b = await chromium.launch({ headless: true });
  try {
    const page = await (await b.newContext()).newPage();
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
    const buf = slot.locator('[data-testid="terminal-buffer"]');
    await page.waitForTimeout(4000);
    let n = 0;
    const run = async (line, timeout = 600_000) => {
      const tag = `E${++n}x`;
      await slot.locator('[data-testid="terminal"]').click();
      await slot.locator('textarea').first().focus();
      await page.keyboard.insertText(`${line}; echo ${tag}$?E`);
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
          const m = new RegExp(tag + '(\\d+)E').exec(t);
          return m && { exit: Number(m[1]), text: t.slice(-900) };
        },
        tag,
        { timeout, polling: 50 },
      );
      return { ms: performance.now() - t, ...(await h.jsonValue()) };
    };
    await run(`mkdir w && cd w && echo '${JSON.stringify(p.pkg)}' > package.json`, 30_000);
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
      const r = await run(`npm ${cmd}${S}`);
      note({
        side,
        name,
        step,
        s: +(r.ms / 1000).toFixed(1),
        exit: r.exit,
        tail: r.text.replace(/\s+/g, ' ').slice(-260),
      });
    }
  } catch (e) {
    note({ side, name, step: 'ERR', tail: String(e).slice(0, 600) });
  } finally {
    await b.close();
  }
}
for (let i = 0; i < Number(process.env.ROUNDS ?? 1); i++)
  for (const name of (process.env.NAMES ?? 'jest,nest').split(','))
    for (const side of (process.env.SIDES ?? 'node,ours,original').split(','))
      side === 'node' ? node(name) : await guest(side, name);
