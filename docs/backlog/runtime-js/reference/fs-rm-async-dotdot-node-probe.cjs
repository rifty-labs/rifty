// Node oracle for `fs-rm-async-dotdot-operand-not-node`: each (form, options, operand) cell of
// `fs/rm-recursive-forms` N times, one fresh `mkdtemp` dir per run, prints the outcomes per cell.
// Run from a fresh temp dir only: `T=$(mktemp -d) && cd "$T" && node <this file> [N] [form,…]`.
// It removes only the per-run dirs it made under `$T`.
const fs = require('node:fs');
process.removeAllListeners('warning');
const os = require('node:os');
const T = fs.realpathSync(process.cwd());
const TMP = fs.realpathSync(os.tmpdir());
if (!T.startsWith(`${TMP}/`) || !require('node:path').basename(T).startsWith('tmp.'))
  throw new Error('run from a fresh mktemp -d dir');
const N = Number(process.argv[2] ?? 2000);
const only = process.argv[3]?.split(',');
// The case's forms, options, operands and cell tree, verbatim.
const cb = (f) => new Promise((res, rej) => f((e) => (e ? rej(e) : res())));
const FORMS = {
  rmSync: async (p, o) => fs.rmSync(p, o),
  rm: (p, o) => cb((d) => fs.rm(p, o, d)),
  promisesRm: (p, o) => fs.promises.rm(p, o),
  rmdirSync: async (p, o) => fs.rmdirSync(p, o),
  rmdir: (p, o) => cb((d) => fs.rmdir(p, o, d)),
  promisesRmdir: (p, o) => fs.promises.rmdir(p, o),
};
const RM = {
  recursive: { recursive: true },
  force: { recursive: true, force: true },
  retries: { recursive: true, force: true, maxRetries: 2, retryDelay: 1 },
};
const RMDIR = {
  recursive: { recursive: true },
  retries: { recursive: true, maxRetries: 2, retryDelay: 1 },
};
const TABLES = {
  rmSync: RM,
  rm: RM,
  promisesRm: RM,
  rmdirSync: RMDIR,
  rmdir: RMDIR,
  promisesRmdir: RMDIR,
};
const OPERANDS = [
  'd',
  'missing',
  'f',
  'L',
  'X',
  'f/x',
  'd/',
  'L/',
  '',
  'd/.',
  'd/..',
  'd/sub/..',
  'sub/../d',
  'L/sub',
];
const tree = (d) => {
  const out = [];
  const walk = (p, n) => {
    const s = fs.lstatSync(p);
    if (s.isSymbolicLink()) out.push(`${n}@${fs.readlinkSync(p)}`);
    else if (s.isDirectory()) {
      out.push(`${n}/`);
      for (const c of fs.readdirSync(p).sort()) walk(`${p}/${c}`, `${n}/${c}`);
    } else out.push(`${n}=${fs.readFileSync(p, 'utf8')}`);
  };
  walk(d, '.');
  return out.join(' ');
};
// The cell three levels below its own fresh dir: no `..` the case spells leaves that dir.
const cell = () => {
  const S = fs.mkdtempSync(`${T}/tmp.`);
  const c = `${S}/a/b/c`;
  fs.mkdirSync(`${c}/d/sub`, { recursive: true });
  fs.mkdirSync(`${c}/d/e`);
  fs.writeFileSync(`${c}/d/sub/f1`, '1');
  fs.writeFileSync(`${c}/d/g`, 'G');
  fs.writeFileSync(`${c}/f`, 'F');
  fs.mkdirSync(`${c}/sub`);
  fs.symlinkSync('d', `${c}/L`);
  fs.symlinkSync('nope', `${c}/X`);
  return { S, c };
};
const run = async (form, opts, at, operand) => {
  const { S, c } = cell();
  const cwd = c + at;
  if (!cwd.startsWith(`${S}/a/b/c`)) throw new Error(`cwd ${cwd} not under ${S}/a/b/c`);
  const red = (s) => (typeof s === 'string' ? s.split(c).join('<C>') : s);
  let r;
  try {
    process.chdir(cwd);
    await FORMS[form](typeof operand === 'function' ? operand(c) : operand, opts);
    r = 'ok';
  } catch (e) {
    r = `${e.code}|${e.errno}|${e.syscall}|${red(e.path)}|${red(e.message)}`;
  } finally {
    process.chdir(T);
  }
  const out = `${r} :: ${tree(c)}`;
  if (!S.startsWith(`${T}/tmp.`)) throw new Error(`refusing to remove ${S}`);
  fs.rmSync(S, { recursive: true, force: true });
  return out;
};
(async () => {
  console.log(process.version, 'N =', N);
  for (const [form, table] of Object.entries(TABLES)) {
    if (only && !only.includes(form)) continue;
    for (const [name, opts] of Object.entries(table)) {
      const rows = [
        ...OPERANDS.map((o) => [JSON.stringify(o), '', o]),
        ['cwd', '/d', (c) => `${c}/d`],
        ['cwd ancestor', '/d/sub', (c) => `${c}/d`],
      ];
      for (const [label, at, operand] of rows) {
        const seen = new Map();
        for (let i = 0; i < N; i++) {
          const o = await run(form, opts, at, operand);
          seen.set(o, (seen.get(o) ?? 0) + 1);
        }
        const dist = [...seen].sort((a, b) => b[1] - a[1]);
        const tag = dist.length === 1 ? 'same' : 'RACES';
        for (const [o, k] of dist) console.log(`${tag} ${form} ${name} ${label} ${k}/${N} => ${o}`);
      }
    }
  }
})();
