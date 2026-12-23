import { registerHooks } from 'node:module';
const S = {
  'virtual:a':
    "import b, { m as n } from 'virtual:b'; export const m = Object.keys(import.meta).join(); export default [m, n, import.meta.url, b, import.meta.main, (() => { try { return import.meta.resolve('./x.js'); } catch (e) { return e.code; } })(), import.meta.resolve('virtual:z'), import.meta.resolve('os')];",
  'virtual:b':
    "export const m = import.meta.url; export default (await import('virtual:c')).default;",
  'virtual:c': 'export default import.meta.url;',
};
const h = registerHooks({
  resolve: (s, c, x) => (S[s] ? { url: s, shortCircuit: true } : x(s, c)),
  load: (u, c, x) => (S[u] ? { source: S[u], format: 'module', shortCircuit: true } : x(u, c)),
});
console.log(JSON.stringify((await import('virtual:a')).default));
for (const s of ['virtual:none', 'https://x.test/a.js', 'nope:x', './none.mjs', 'nopkg'])
  await import(s).then(
    (m) => console.log(s, JSON.stringify(m.default)),
    (e) => console.log(s, e.name, e.code, e.message.split('\n')[0].replaceAll(process.cwd(), '~')),
  );
h.deregister();
await import('virtual:a').then(
  () => console.log('cached'),
  (e) => console.log(e.code, e.message.split('\n')[0]),
);
for (const options of [
  5,
  null,
  { with: 5 },
  { with: null },
  { with: { type: 5 } },
  { with: undefined },
  {},
])
  await import('node:fs', options).then(
    () => console.log('taken'),
    (error) => console.log(error.name, error.message),
  );
