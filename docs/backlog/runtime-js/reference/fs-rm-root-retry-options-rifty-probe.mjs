// rifty side of fs-rm-root-retry-options-node-probe.cjs: the guest fs over MemoryFsSync (virtual only).
// From the repo root: node --experimental-transform-types docs/backlog/runtime-js/reference/fs-rm-root-retry-options-rifty-probe.mjs
import { registerHooks } from 'node:module';
registerHooks({
  resolve(s, c, n) {
    try {
      return n(s, c);
    } catch (e) {
      if (e.code === 'ERR_MODULE_NOT_FOUND' && s.startsWith('.')) return n(`${s}.ts`, c);
      throw e;
    }
  },
});
registerHooks({
  load(u, c, n) {
    return u.endsWith('.json') ? n(u, { ...c, importAttributes: { type: 'json' } }) : n(u, c);
  },
});
import { pathToFileURL } from 'node:url';
const local = (s) => import(pathToFileURL(`packages/${s}`).href);
const fs = (await local('runtime-js/src/builtins/fs.ts')).default;
const { MemoryFsSync, setSyncMirror } = await local('vfs/src/sync-mirror.ts');
const show = (f) => {
  try {
    f();
    return 'ok';
  } catch (e) {
    return `${e.code}|${e.syscall}|${e.message}`;
  }
};
const mk = () => {
  const m = new MemoryFsSync();
  m.mkdirSync('/w/d/e', { recursive: true });
  m.writeFileSync('/w/d/e/f', new Uint8Array([1]));
  m.writeFileSync('/w/g', new Uint8Array([2]));
  setSyncMirror(m);
  return m;
};
const left = (m) =>
  JSON.stringify([
    m.readdirSync('/').map((d) => d.name),
    m.existsSync('/w/d') ? m.readdirSync('/w/d').map((d) => d.name) : null,
  ]);
for (const op of ['/w/d/.', '/', '/.', '/./', '/..']) {
  const m = mk();
  console.log(
    'rmSync',
    op,
    '=>',
    show(() => fs.rmSync(op, { recursive: true })),
    left(m),
  );
}
{
  const m = mk();
  console.log(
    'rmdirSync recursive /. =>',
    show(() => fs.rmdirSync('/.', { recursive: true })),
    left(m),
  );
}
const cb = (f) =>
  new Promise((r) => {
    try {
      f((e) => r(e ? e.code : 'ok'));
    } catch (e) {
      r(`throws ${e.code}`);
    }
  });
for (const o of [
  { maxRetries: -1 },
  { maxRetries: 'x' },
  { retryDelay: 'x' },
  { retryDelay: -1 },
  { maxRetries: 1.5 },
]) {
  mk();
  const p = '/missing';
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
