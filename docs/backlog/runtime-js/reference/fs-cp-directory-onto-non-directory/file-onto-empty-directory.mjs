// node <this>, from the repository root (isolate-host built): a file `s/sub` copied onto an empty directory `t/sub` —
// the answer and what `t` holds after, in Node (one process a case) and in an isolate (`runCode`, its main process).
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const program = (only) => `
const ONLY = ${only};
const fs = require('fs'); const path = require('path'); const os = require('os');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cpt-'));
console.log('BASE ' + base);
const walk = (p) => { const s = fs.lstatSync(p); if (s.isDirectory()) return '{' + fs.readdirSync(p).sort().map((n) => n + ':' + walk(p + '/' + n)).join(',') + '}'; return JSON.stringify(fs.readFileSync(p, 'utf8')); };
const cases = [['cpSync', { recursive: true, force: false }], ['cpSync', { recursive: true, force: true }], ['cpSync filter', { recursive: true, force: false }], ['cpSync filter', { recursive: true, force: true }], ['cp', { recursive: true }], ['promises.cp', { recursive: true }], ['promises.cp', { recursive: true, force: true }]];
(async () => {
  for (const [i, [way, o]] of cases.entries()) {
    if (ONLY >= 0 && i !== ONLY) continue;
    const d = base + '/' + i;
    fs.mkdirSync(d + '/s', { recursive: true }); fs.writeFileSync(d + '/s/sub', 'new');
    fs.mkdirSync(d + '/t/sub', { recursive: true }); 
    console.log('CELL ' + i);
    let r = 'ok';
    try {
      if (way === 'promises.cp') await fs.promises.cp(d + '/s', d + '/t', o);
      else if (way === 'cp') await new Promise((ok, no) => fs.cp(d + '/s', d + '/t', o, (e) => (e ? no(e) : ok())));
      else fs.cpSync(d + '/s', d + '/t', way.includes('filter') ? { ...o, filter: () => true } : o);
    } catch (e) { r = e.code; }
    console.log('GOT ' + way + ' ' + JSON.stringify(o) + ': ' + r + ' | t = ' + walk(d + '/t'));
  }
  fs.rmSync(base, { recursive: true, force: true });
  process.exit(0);
})();`;
const got = (text) =>
  text
    .split('\n')
    .filter((l) => l.startsWith('GOT '))
    .map((l) => l.slice(4));
console.log('== node');
for (let i = 0; i < 7; i++) {
  const one = spawnSync(process.execPath, ['-e', program(i)], { encoding: 'utf8' });
  const made = one.stdout.match(/^BASE (.*cpt-\w+)$/m)?.[1];
  if (made) rmSync(made, { recursive: true, force: true });
  console.log(
    got(one.stdout).join('\n') || `case ${i}: no answer, ${one.stderr.trim().split('\n')[0]}`,
  );
}
const { runCode } = await import(
  pathToFileURL(resolve('packages/isolate-host/dist/index.js')).href
);
const r = await runCode(program(-1));
console.log(`== isolate exit ${r.exitCode}\n${got(r.stdout).join('\n')}${r.stderr}`);
