import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// node probe.mjs <isolate-host dist/index.js> [e] [out.json]: each program as p.mjs, p.cjs (and -e) in live Node and in isolate-host.
const dist = process.argv[2];
const { createSandbox, runCode } = await import(dist);
const H = `process.on('uncaughtException', (err) => { err.message = 'my-cli failed: ' + err.message; console.log(err.stack.split('\\n')[0]); console.log(String(err)); process.exit(3); });\n`;
const progs = {
  exitMsg: {
    both: `const e = new Error('initial'); process.on('exit', () => { e.message = 'updated'; }); throw e;`,
  },
  getter: {
    both: `const e = new Error('x'); Object.defineProperty(e, 'stack', { configurable: true, get() { process.exitCode = 42; console.log('stack getter ran'); return 'S'; } }); process.on('uncaughtException', () => { console.log('handled'); }); throw e;`,
  },
  prefixTop: { both: `${H}throw new Error('initial');` },
  prefixFn: { both: `${H}function f() { throw new Error('initial'); }\nf();` },
  prefixAwait: {
    mjs: `${H}await Promise.reject(new Error('initial'));`,
    cjs: `${H}(async () => { await Promise.reject(new Error('initial')); })();`,
  },
  control: { both: `throw new Error('plain');` },
};
// stdout; the report's error line; whether a `<file>:<line>` header heads it; the status.
const sum = (r) => {
  const lines = (r.stderr ?? '').split('\n');
  return {
    out: JSON.stringify(r.stdout),
    err: JSON.stringify(lines.find((l) => /^[\w$]*Error\b/.test(l)) ?? ''),
    header: /:\d+$/.test(lines[0] ?? ''),
    code: r.exitCode,
  };
};
const rows = [];
for (const [name, p] of Object.entries(progs)) {
  for (const ext of ['mjs', 'cjs', 'e']) {
    if (ext === 'e' && process.argv[3] !== 'e') continue;
    const code = ext === 'e' ? (p.cjs ?? p.both) : (p[ext] ?? p.both);
    const dir = mkdtempSync(join(tmpdir(), 'b28-'));
    let nr;
    try {
      if (ext !== 'e') writeFileSync(join(dir, `p.${ext}`), code);
      const s = spawnSync(process.execPath, ext === 'e' ? ['-e', code] : [`p.${ext}`], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 10000,
      });
      const cut = (t) => t.replaceAll(dir, '<cwd>');
      nr = { stdout: cut(s.stdout), stderr: cut(s.stderr), exitCode: s.status };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    let rr;
    if (ext === 'e') rr = await runCode(code, { timeoutMs: 10000 });
    else {
      const sb = await createSandbox();
      try {
        await sb.writeFile(`p.${ext}`, code);
        rr = await sb.exec(`p.${ext}`, { timeoutMs: 10000 });
      } finally {
        await sb.destroy();
      }
    }
    const a = sum(nr);
    const b = sum(rr);
    rows.push({
      name,
      ext,
      node: a,
      rifty: b,
      same: JSON.stringify(a) === JSON.stringify(b),
      nodeStderr: nr.stderr,
      riftyStderr: rr.stderr,
    });
  }
}
for (const r of rows) {
  console.log(
    `${r.same ? 'SAME' : 'DIFF'} ${r.name}.${r.ext}\n  node : out=${r.node.out} err=${r.node.err} header=${r.node.header} code=${r.node.code}\n  rifty: out=${r.rifty.out} err=${r.rifty.err} header=${r.rifty.header} code=${r.rifty.code}`,
  );
}
writeFileSync(process.argv[4] ?? '/dev/null', JSON.stringify(rows, null, 2));
process.exit(0);
