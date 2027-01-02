// node probe2.mjs <isolate-host dist/index.js>: reads of `stack` before the report, live Node vs isolate-host.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { createSandbox, runCode } = await import(process.argv[2]);
const progs = {
  getterUnhandled: `let n = 0; const e = new Error('x'); Object.defineProperty(e, 'stack', { configurable: true, get() { n++; return 'S' + n; } }); process.on('exit', () => { process.stdout.write('reads before exit listener: ' + n + '\\n'); }); throw e;`,
  monitorReads: `process.on('uncaughtExceptionMonitor', (e) => { console.log('monitor', e.stack.split('\\n')[0]); }); throw new Error('m');`,
  exitReads: `const e = new Error('initial'); process.on('exit', () => { e.message = 'updated'; console.log('exit', e.stack.split('\\n')[0]); }); throw e;`,
  exitReject: `const e = new Error('initial'); process.on('exit', () => { e.message = 'updated'; }); Promise.reject(e);`,
};
for (const [name, code] of Object.entries(progs))
  for (const ext of name === 'exitReject' ? ['mjs', 'cjs', 'e'] : ['mjs', 'cjs']) {
    const dir = mkdtempSync(join(tmpdir(), 'b28-'));
    if (ext !== 'e') writeFileSync(join(dir, `p.${ext}`), code);
    const argv = ext === 'e' ? ['-e', code] : [`p.${ext}`];
    const s = spawnSync(process.execPath, argv, { cwd: dir, encoding: 'utf8' });
    rmSync(dir, { recursive: true, force: true });
    let r;
    if (ext === 'e') r = await runCode(code, { timeoutMs: 10000 });
    else {
      const sb = await createSandbox();
      await sb.writeFile(`p.${ext}`, code);
      r = await sb.exec(`p.${ext}`, { timeoutMs: 10000 });
      await sb.destroy();
    }
    const clean = (t) =>
      t
        .replace(/\/\S*b28-\w+\//g, '<cwd>/')
        .replace(/\/workspace\//g, '<cwd>/')
        .split('\n')
        .filter((l) => !/^\s+at /.test(l))
        .join('|');
    console.log(
      `${name}.${ext}\n  node : ${s.status} ${JSON.stringify(s.stdout)} ${JSON.stringify(clean(s.stderr))}\n  rifty: ${r.exitCode} ${JSON.stringify(r.stdout)} ${JSON.stringify(clean(r.stderr))}`,
    );
  }
process.exit(0);
