// node probe3.mjs <isolate-host dist/index.js>: a `stack` getter on a rejection's reason, live Node vs isolate-host.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { createSandbox, runCode } = await import(process.argv[2]);
const G = `const e = new Error('x'); Object.defineProperty(e, 'stack', { configurable: true, get() { process.exitCode = 42; console.log('stack getter ran'); return 'S'; } });`;
const progs = {
  uncaught: `${G} process.on('uncaughtException', () => { console.log('handled'); }); (async () => { await Promise.reject(e); })();`,
  unhandledRejection: `${G} process.on('unhandledRejection', () => { console.log('handled'); }); Promise.reject(e);`,
};
for (const [name, code] of Object.entries(progs))
  for (const ext of ['mjs', 'cjs', 'e']) {
    const dir = mkdtempSync(join(tmpdir(), 'b28-'));
    if (ext !== 'e') writeFileSync(join(dir, `p.${ext}`), code);
    const s = spawnSync(process.execPath, ext === 'e' ? ['-e', code] : [`p.${ext}`], {
      cwd: dir,
      encoding: 'utf8',
    });
    rmSync(dir, { recursive: true, force: true });
    let r;
    if (ext === 'e') r = await runCode(code, { timeoutMs: 10000 });
    else {
      const sb = await createSandbox();
      try {
        await sb.writeFile(`p.${ext}`, code);
        r = await sb.exec(`p.${ext}`, { timeoutMs: 10000 });
      } finally {
        await sb.destroy();
      }
    }
    console.log(
      `${name}.${ext}\n  node : ${s.status} ${JSON.stringify(s.stdout)}\n  rifty: ${r.exitCode} ${JSON.stringify(r.stdout)}`,
    );
  }
process.exit(0);
