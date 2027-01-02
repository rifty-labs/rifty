// pnpm --filter @riftydev/isolate-host build, then from the repository root: node <this file>
// One program, in Node (a child `node -e`) and in a V8 isolate (`runCode` of packages/isolate-host/dist, the isolate's
// main process): {fs.cpSync, fs.cp, fs.promises.cp} × {no filter, `filter: () => true`} × {a directory onto a file, a
// file onto a directory, a directory onto a link to a file}, each at the top and inside a tree (`s/sub` onto `t/sub`) ×
// every set of {recursive, force, errorOnExist}, each given (a name not in the set: `false`, so `force` too). Prints
// each cell's answer (`code: message`, the base directory as <base>) in both and whether they are the same.
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** `only`: the one cell to run (Node's `cpSync` without a filter aborts the process on some: one process a cell). */
const program = (only) => String.raw`
const ONLY = ${only};
const fs = require('fs'); const path = require('path'); const os = require('os');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cpt-'));
console.log('BASE ' + base);
const shapes = {
  'directory onto a file': (d) => { fs.mkdirSync(d + '/s'); fs.writeFileSync(d + '/s/f', 'f'); fs.writeFileSync(d + '/t', 't'); },
  'file onto a directory': (d) => { fs.writeFileSync(d + '/s', 's'); fs.mkdirSync(d + '/t'); },
  'directory onto a link to a file': (d) => { fs.mkdirSync(d + '/s'); fs.writeFileSync(d + '/s/f', 'f'); fs.writeFileSync(d + '/file', 'x'); fs.symlinkSync(d + '/file', d + '/t'); },
  // inside a tree: s/sub and t/sub, t a directory
  'nested: directory onto a file': (d) => { fs.mkdirSync(d + '/s/sub', { recursive: true }); fs.writeFileSync(d + '/s/sub/f', 'f'); fs.mkdirSync(d + '/t'); fs.writeFileSync(d + '/t/sub', 't'); },
  'nested: file onto a directory': (d) => { fs.mkdirSync(d + '/s', { recursive: true }); fs.writeFileSync(d + '/s/sub', 's'); fs.mkdirSync(d + '/t/sub', { recursive: true }); },
  'nested: directory onto a link to a file': (d) => { fs.mkdirSync(d + '/s/sub', { recursive: true }); fs.writeFileSync(d + '/s/sub/f', 'f'); fs.mkdirSync(d + '/t'); fs.writeFileSync(d + '/file', 'x'); fs.symlinkSync(d + '/file', d + '/t/sub'); },
};
const answer = (e) => e ? (e.code + ': ' + String(e.message).split(base).join('<base>')) : 'ok';
const ways = {
  cpSync: (s, t, o) => { try { fs.cpSync(s, t, o); return Promise.resolve(answer()); } catch (e) { return Promise.resolve(answer(e)); } },
  cp: (s, t, o) => new Promise((done) => fs.cp(s, t, o, (e) => done(answer(e)))),
  'promises.cp': (s, t, o) => fs.promises.cp(s, t, o).then(() => answer(), answer),
};
(async () => {
  let n = 0;
  for (const [way, call] of Object.entries(ways))
    for (const filter of [false, true])
      for (const [shape, make] of Object.entries(shapes))
        for (let bits = 0; bits < 8; bits++) {
          const o = { recursive: !!(bits & 1), force: !!(bits & 2), errorOnExist: !!(bits & 4) };
          const d = base + '/' + n++;
          const flags = Object.entries(o).filter(([, v]) => v).map(([k]) => k).join('+') || 'none';
          const cell = [way, filter ? 'filter' : 'no filter', shape, flags].join(' · ');
          if (ONLY >= 0 && ONLY !== n - 1) continue;
          console.log('CELL ' + cell + ' => ');
          fs.mkdirSync(d);
          make(d);
          const options = filter ? { ...o, filter: () => true } : o;
          const got = await call(d + '/s', d + '/t', options);
          console.log('GOT ' + cell + ' => ' + got);
        }
  fs.rmSync(base, { recursive: true, force: true });
  process.exit(0);
})();`;

const CELLS = 288;
/** Each cell started; its answer, or what the process printed when it ended without one. */
const cells = (text, stderr) => {
  const out = new Map();
  for (const l of text.split('\n')) {
    const space = l.indexOf(' ');
    const [cell, got] = l.slice(space + 1).split(' => ');
    if (l.startsWith('CELL '))
      out.set(cell, `no answer, the process ended: ${stderr.trim().split('\n')[0]}`);
    if (l.startsWith('GOT ')) out.set(cell, got);
  }
  return out;
};
const n = new Map();
for (let i = 0; i < CELLS; i++) {
  const one = spawnSync(process.execPath, ['-e', program(i)], { encoding: 'utf8' });
  // a process that aborted left its directory
  const made = one.stdout.match(/^BASE (.*cpt-\w+)$/m)?.[1];
  if (made) rmSync(made, { recursive: true, force: true });
  for (const [cell, got] of cells(one.stdout, one.stderr)) n.set(cell, got);
}
const { runCode } = await import(
  pathToFileURL(resolve('packages/isolate-host/dist/index.js')).href
);
const isolate = await runCode(program(-1));
const r = cells(isolate.stdout, isolate.stderr);
if (n.size !== CELLS || r.size !== CELLS)
  console.log(
    `node: ${n.size} cells; isolate: ${r.size} cells, exit ${isolate.exitCode} ${isolate.stderr}`,
  );
const differ = new Map();
/** The answer's code, `ok`, or `ended` (the process ended without an answer). */
const code = (got) =>
  got === 'ok' ? 'ok' : got.startsWith('no answer') ? 'ended' : got.slice(0, got.indexOf(':'));
for (const [cell, got] of n) {
  const there = r.get(cell);
  const same = there === got;
  console.log(
    `${same ? 'same   ' : 'DIFFERS'} ${cell}\n  node:    ${got}${same ? '' : `\n  isolate: ${there}`}`,
  );
  if (!same) {
    const [way, filter, shape, flags] = cell.split(' · ');
    const group = `${way} · ${filter} · ${shape} · ${flags.includes('recursive') ? 'recursive' : 'not recursive'}`;
    const pair = `Node ${code(got)}, isolate ${code(there)}`;
    if (!differ.has(group)) differ.set(group, new Map());
    differ.get(group).set(pair, [...(differ.get(group).get(pair) ?? []), flags]);
  }
}
const top = [...n].filter(([c]) => !c.includes('nested'));
const count = (list) => list.filter(([c, g]) => r.get(c) !== g).length;
console.log(
  `\n${count([...n])} of ${n.size} cells differ (at the top ${count(top)} of ${top.length}); by way · filter · shape · recursive, the codes, the option sets:`,
);
for (const [group, pairs] of differ)
  for (const [pair, flags] of pairs) console.log(`  ${group}: ${pair} (${flags.join(', ')})`);
