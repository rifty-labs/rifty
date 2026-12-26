// Node oracle for `fs-rm-sync-root-operand-clears-vfs` and `fs-rm-retry-options-unvalidated`.
// Run from a fresh temp dir only: `T=$(mktemp -d) && cd "$T" && node <this file>` — it removes `./w` only.
const fs = require('node:fs');
const T = process.cwd();
if (!require('node:path').basename(T).startsWith('tmp.'))
  throw new Error('run from a fresh mktemp -d dir');
const show = (f) => {
  try {
    f();
    return 'ok';
  } catch (e) {
    return `${e.code}|${e.syscall}|${e.message}`;
  }
};
const mk = () => {
  fs.rmSync(`${T}/w`, { recursive: true, force: true });
  fs.mkdirSync(`${T}/w/d/e`, { recursive: true });
  fs.writeFileSync(`${T}/w/d/e/f`, 'x');
  fs.writeFileSync(`${T}/w/g`, 'y');
};
const left = () => JSON.stringify(fs.existsSync(`${T}/w/d`) ? fs.readdirSync(`${T}/w/d`) : null);
console.log(process.version);
for (const op of ['/w/d/.', '/w/d/./']) {
  mk();
  console.log(
    'rmSync recursive',
    op,
    '=>',
    show(() => fs.rmSync(T + op, { recursive: true })),
    'd:',
    left(),
  );
}
mk();
console.log(
  'rmdirSync recursive /w/d/. =>',
  show(() => fs.rmdirSync(`${T}/w/d/.`, { recursive: true })),
  'd:',
  left(),
);
const p = `${T}/missing`;
const cb = (f) =>
  new Promise((r) => {
    try {
      f((e) => r(e ? e.code : 'ok'));
    } catch (e) {
      r(`throws ${e.code}`);
    }
  });
(async () => {
  for (const o of [
    { maxRetries: -1 },
    { maxRetries: 'x' },
    { retryDelay: 'x' },
    { retryDelay: -1 },
    { maxRetries: 1.5 },
  ]) {
    const rows = [
      show(() => fs.rmSync(p, { force: true, ...o })).split('|')[0],
      show(() => fs.rmdirSync(p, { recursive: true, ...o })).split('|')[0],
      await cb((d) => fs.rm(p, { force: true, ...o }, d)),
      await cb((d) => fs.rmdir(p, { recursive: true, ...o }, d)),
      await fs.promises.rm(p, { force: true, ...o }).then(
        () => 'ok',
        (e) => e.code,
      ),
      await fs.promises.rmdir(p, { recursive: true, ...o }).then(
        () => 'ok',
        (e) => e.code,
      ),
    ];
    console.log(
      JSON.stringify(o),
      'rmSync rmdirSync rm rmdir promises.rm promises.rmdir:',
      rows.join(' '),
    );
  }
})();
