// The 21 rows red on Ubuntu 26.04 before the recording: host live (/usr/bin), GNU coreutils 9.7 + bash 5.3.9 (gnu* shim),
// the recording (coreutils 9.4 + bash 5.3.9 in ubuntu:24.04; rifty answers it; the two `cd ""` rows since audit B46).
// node three-columns.mjs <worktree> <tmpdir>
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
const [wt, tmp] = process.argv.slice(2);
if (!tmp || !existsSync(tmp)) throw new Error('tmp');
const shim = mkdtempSync(join(tmp, 'gnu-shim-'));
for (const f of readdirSync('/usr/bin'))
  if (f.startsWith('gnu') && f.length > 3) symlinkSync(`/usr/bin/${f}`, join(shim, f.slice(3)));
const rec = (n) =>
  JSON.parse(readFileSync(join(wt, `packages/shell/fixtures/${n}/linux.json`), 'utf8')).rows;
const EO = rec('empty-operand');
const CM = rec('cp-mv-same-entry');
const eoTree = (d) => {
  mkdirSync(join(d, 'd'), { recursive: true });
  writeFileSync(join(d, 'd/g'), 'g');
  writeFileSync(join(d, 'f'), 'f');
  symlinkSync('f', join(d, 'l'));
};
const spec = (s) => (d) => {
  mkdirSync(d, { recursive: true });
  chmodSync(d, 0o755);
  for (const [r, e] of Object.entries(s)) {
    const at = join(d, r);
    if (e[0] === 'd') {
      mkdirSync(at, { recursive: true });
      chmodSync(at, e[1]);
    } else if (e[0] === 'f') {
      writeFileSync(at, e[1]);
      chmodSync(at, e[2]);
    } else symlinkSync(e[1], at);
  }
};
const cmTree = spec({
  d: ['d', 0o750],
  'd/a': ['f', 'da', 0o644],
  'd/sub': ['d', 0o755],
  'd/sub/x': ['f', 'x', 0o644],
  f: ['f', 'f', 0o640],
  g: ['f', 'g', 0o644],
  l: ['l', 'f'],
  l2: ['l', 'f'],
  l3: ['l', 'l'],
  dangling: ['l', 'nope'],
  'd/lf': ['l', '../f'],
  ld: ['l', 'd'],
  loop: ['l', 'loop'],
  lsub: ['l', 'd/sub'],
  p: ['l', '.'],
});
const DOT = {
  a: ['d', 0o755],
  'a/b': ['d', 0o755],
  'a/b/f': ['f', 'F', 0o644],
  'a/q': ['d', 0o755],
  'a/q/b': ['d', 0o755],
  'a/q/b/f': ['f', 'keep', 0o644],
  'a/e': ['d', 0o755],
  p: ['l', 'a/b'],
};
const KIND = {
  d: ['d', 0o750],
  'd/a': ['f', 'A', 0o644],
  'd/z': ['f', 'Z', 0o644],
  e: ['d', 0o755],
  'e/d': ['d', 0o755],
  'e/d/a': ['d', 0o755],
};
const dump = (root, modes) => {
  const out = [];
  const walk = (p, n) => {
    const st = lstatSync(p);
    const m = modes ? `[${(st.mode & 0o7777).toString(8)}]` : '';
    if (st.isSymbolicLink()) return out.push(`${n}@${readlinkSync(p)}`);
    if (!st.isDirectory()) return out.push(`${n}${m}=${JSON.stringify(readFileSync(p, 'utf8'))}`);
    out.push(`${n}${m}/`);
    for (const c of readdirSync(p).sort()) walk(`${p}/${c}`, `${n}/${c}`);
  };
  for (const c of readdirSync(root).sort()) walk(`${root}/${c}`, c);
  return out.join(' ');
};
const run = (command, build, modes, path) => {
  const o = mkdtempSync(join(tmp, 'probe-'));
  const d = join(o, 't');
  try {
    build(d);
    const g = spawnSync('bash', ['-c', command], {
      cwd: d,
      env: { PATH: path, LC_ALL: 'C' },
      encoding: 'utf8',
    });
    const tree = existsSync(d) ? dump(d, modes) : 'GONE';
    return {
      exit: g.status,
      stdout: g.stdout.replaceAll(d, '/t'),
      stderr: g.stderr.replaceAll('bash: line 1: ', '').replaceAll(d, '/t'),
      tree,
    };
  } finally {
    rmSync(o, { recursive: true, force: true });
  }
};
const ROWS = [
  ...[
    'cd "" && pwd',
    'cd "" && rm -rf *',
    'cp -r l ""',
    'env ""',
    'mv f ""',
    'mv l ""',
    'mv -n d ""',
    'mv -n f ""',
    'mv -n l ""',
    'realpath ""',
    'realpath f ""',
  ].map((c) => ['empty-operand', c, eoTree, false, EO[c]]),
  ...[
    'mv -n l l2',
    'mv -n dangling dangling',
    'mv -n f dangling',
    'mv -n f f',
    'mv -n l l',
    'mv -n f l',
    'mv -n l f',
    'mv -n d/a f d/',
  ].map((c) => ['cp-mv', c, cmTree, true, CM[c]]),
  [
    'cp-mv',
    'cd p && mv -n . ../e',
    spec(DOT),
    true,
    CM[`cd p && mv -n . ../e ${JSON.stringify(DOT)}`],
  ],
  ['cp-mv', 'cp -r d e', spec(KIND), true, CM[`cp -r d e ${JSON.stringify(KIND)}`]],
];
const show = (r) =>
  `exit ${r.exit}; stdout ${JSON.stringify(r.stdout)}; stderr ${JSON.stringify(r.stderr)}; tree ${JSON.stringify(r.tree)}`;
const out = [];
for (const [file, c, build, modes, g94] of ROWS) {
  if (!g94) throw new Error(`no recording: ${c}`);
  const host = run(c, build, modes, '/usr/bin:/bin');
  const g97 = run(c, build, modes, `${shim}:/usr/bin:/bin`);
  out.push({
    file,
    command: c,
    host: show(host),
    gnu97bash53: show(g97),
    recorded94bash539: show(g94),
    treeHostEq94: host.tree === g94.tree,
    tree97Eq94: g97.tree === g94.tree,
    hostEq97: JSON.stringify(host) === JSON.stringify(g97),
  });
}
rmSync(shim, { recursive: true });
console.log(JSON.stringify(out, null, 1));
