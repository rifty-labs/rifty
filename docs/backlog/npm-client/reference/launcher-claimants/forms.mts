/** Who holds `.bin/<command>`: generated forms (who claims it, who goes, when, which npm command) and the one
 * registry npm and rifty install them from. Run by `run.mts`, compared by `table.mjs` (how: there). */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  SASS_TRIGGER_VERSION as V,
  loadOfficialSassEntries,
} from '../../../../../packages/npm-client/src/_test-fixtures/sass-embedded-substitution.ts';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from '../../../../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { computeIntegrity } from '../../../../../packages/npm-client/src/tarball-cache.ts';

type S = Record<string, string>;
interface Fields {
  readonly [field: string]: unknown;
  readonly bin?: S;
}
/** `P` is the project's; `T` has the same command: rifty's twin of `P`, or any other package. */
export interface Pair {
  id: string;
  P: string;
  T: string;
  cmd: string;
  pv: string;
  tv: string;
}
export const PAIRS: Pair[] = [
  { id: 'sass', P: 'sass-embedded', T: 'sass', cmd: 'sass', pv: V, tv: V },
  { id: 'rollup', P: 'rollup', T: '@rollup/wasm-node', cmd: 'rollup', pv: '4.30.0', tv: '4.30.0' },
  { id: 'esbuild', P: 'esbuild', T: 'esbuild-wasm', cmd: 'esbuild', pv: '0.28.0', tv: '0.28.0' },
  { id: 'toolZA', P: 'zz-tool', T: 'aa-tool', cmd: 'tool', pv: '1.0.0', tv: '1.0.0' },
  { id: 'toolAZ', P: 'aa-tool', T: 'zz-tool', cmd: 'tool', pv: '1.0.0', tv: '1.0.0' },
];
const WHEN = ['ok', 'preinstall', 'install', 'postinstall', 'tar'] as const;
type When = (typeof WHEN)[number];
const scriptsOf = (w: When) => (w === 'ok' || w === 'tar' ? {} : { scripts: { [w]: 'false' } });
const published = new Map<string, { manifest: Fields; bytes: Uint8Array }>();
async function pub(
  name: string,
  version: string,
  fields: Fields = {},
  inside: Readonly<Record<string, Fields>> = {},
) {
  if (published.has(name)) return;
  const manifest = { name, version, ...fields };
  const files: S = { 'package.json': JSON.stringify(manifest), 'index.js': '' };
  for (const t of Object.values(fields.bin ?? {}))
    files[t] = `#!/usr/bin/env node\nconsole.log(${JSON.stringify(name)});\n`;
  for (const [at, m] of Object.entries(inside)) {
    files[`${at}/package.json`] = JSON.stringify(m);
    for (const t of Object.values(m.bin ?? {})) files[`${at}/${t}`] = '#!/usr/bin/env node\n';
  }
  const e = Object.entries(files).flatMap(([p, t]) => {
    const b = new TextEncoder().encode(t);
    return [buildHeader(`package/${p}`, b.length), padToBlock(b)];
  });
  published.set(name, { manifest, bytes: await gzip(concat(...e, TAR_TRAILER)) });
}
for (const { manifest, tarball } of await loadOfficialSassEntries()) {
  const { dist: _, ...rest } = manifest;
  published.set(manifest.name, { manifest: rest, bytes: tarball });
}
await pub('sass-embedded', V, {
  dependencies: { '@bufbuild/protobuf': '^2.5.0', immutable: '^5.1.5', rxjs: '^7.4.0' },
  bin: { sass: 'dist/bin/sass.js' },
  optionalDependencies: { 'sass-embedded-all-unknown': V, 'sass-embedded-linux-x64': V },
});
await pub('sass-embedded-all-unknown', V, {
  dependencies: { sass: V },
  cpu: ['!arm', '!arm64', '!x64'],
});
await pub('sass-embedded-linux-x64', V, { os: ['linux'], cpu: ['x64'] });
await pub('@bufbuild/protobuf', '2.12.0');
await pub('rxjs', '7.8.2');
await pub('@parcel/watcher', '2.5.1');
await pub('rollup', '4.30.0', { bin: { rollup: 'dist/bin/rollup' } });
await pub('@rollup/wasm-node', '4.30.0', { bin: { rollup: 'dist/bin/rollup' } });
await pub('esbuild', '0.28.0', { bin: { esbuild: 'bin/esbuild' } });
await pub('esbuild-wasm', '0.28.0', { bin: { esbuild: 'bin/esbuild' } });
await pub('aa-tool', '1.0.0', { bin: { tool: 'aa.js' } });
await pub('zz-tool', '1.0.0', { bin: { tool: 'zz.js' } });
await pub('extra', '1.0.0');
await pub('in-bundle', '1.0.0');
export interface Step {
  deps: S;
  optional?: S;
  ci?: true;
  uninstall?: string[];
}
export interface Form {
  id: string;
  cmd: string;
  steps: Step[];
}
export const forms: Form[] = [];
for (const { id, P, T, cmd, pv, tv } of PAIRS) {
  const wit = `echo "$npm_package_name $(readlink ../.bin/${cmd})" >> $INIT_CWD/w.txt; ${cmd} --version`;
  for (const n of ['a-witness', 'witness'])
    for (const e of ['install', 'postinstall'])
      await pub(`${n}-${e}-${cmd}`, '1.0.0', { scripts: { [e]: wit } });
  for (const w of WHEN) {
    await pub(`opt-${w}-${id}`, '1.0.0', { dependencies: { [T]: tv }, ...scriptsOf(w) });
    await pub(`opt-self-${w}-${id}`, '1.0.0', { bin: { [cmd]: 'self.js' }, ...scriptsOf(w) });
    await pub(`opt-p-${w}-${id}`, '1.0.0', { dependencies: { [P]: pv }, ...scriptsOf(w) });
    await pub(`opt-both-${w}-${id}`, '1.0.0', {
      dependencies: { [P]: pv, [T]: tv },
      ...scriptsOf(w),
    });
    await pub(`mid-${w}-${id}`, '1.0.0', { dependencies: { [T]: tv }, ...scriptsOf(w) });
    // `in-bundle` needs T. Full: as `npm pack` has it; nested: T below it; missing: no T; unlisted: no T, and `dependencies` does not name `in-bundle`.
    const inB = { name: 'in-bundle', version: '1.0.0', dependencies: { [T]: tv } };
    const t = { name: T, version: tv, bin: { [cmd]: 'cli.js' } };
    const IB = 'node_modules/in-bundle';
    const bd = { bundleDependencies: ['in-bundle'] };
    const dep = { dependencies: { 'in-bundle': '1.0.0' } };
    await pub(
      `opt-bfull-${w}-${id}`,
      '1.0.0',
      { ...bd, ...dep, ...scriptsOf(w) },
      { [IB]: inB, [`node_modules/${T}`]: t },
    );
    await pub(
      `opt-bnested-${w}-${id}`,
      '1.0.0',
      { ...bd, ...dep, ...scriptsOf(w) },
      { [IB]: inB, [`${IB}/node_modules/${T}`]: t },
    );
    await pub(
      `opt-bmissing-${w}-${id}`,
      '1.0.0',
      { ...bd, ...dep, ...scriptsOf(w) },
      { [IB]: inB },
    );
    await pub(`opt-bunlisted-${w}-${id}`, '1.0.0', { ...bd, ...scriptsOf(w) }, { [IB]: inB });
    await pub(`opt-mid-${w}-${id}`, '1.0.0', { dependencies: { [`mid-${w}-${id}`]: '1.0.0' } });
  }
  // The package that fails is itself bundled, by a required one; or it only needs one that bundles.
  const inBundle = { name: 'in-bundle', version: '1.0.0', dependencies: { [T]: tv } };
  const bundles = { bundleDependencies: ['in-bundle'] };
  for (const w of WHEN) {
    const inside = { 'node_modules/in-bundle': { ...inBundle, ...scriptsOf(w) } };
    const optionalDependencies = { 'in-bundle': '1.0.0' };
    await pub(`req-binner-${w}-${id}`, '1.0.0', { ...bundles, optionalDependencies }, inside);
    const dependencies = { [`carrier-${id}`]: '1.0.0' };
    await pub(`opt-bvia-${w}-${id}`, '1.0.0', { dependencies, ...scriptsOf(w) });
  }
  const named = { dependencies: { 'in-bundle': '1.0.0' } };
  // It needs T itself too, and the bundled one has T as a peer: a tarball as `npm pack` makes it.
  const peerDependencies = { [T]: tv };
  const peers = {
    bpeer: { peerDependencies },
    bpeeropt: { peerDependencies, peerDependenciesMeta: { [T]: { optional: true } } },
  };
  for (const [shape, asks] of Object.entries(peers))
    for (const w of WHEN)
      await pub(
        `opt-${shape}-${w}-${id}`,
        '1.0.0',
        { ...bundles, dependencies: { ...named.dependencies, [T]: tv }, ...scriptsOf(w) },
        { 'node_modules/in-bundle': { name: 'in-bundle', version: '1.0.0', ...asks } },
      );
  await pub(
    `carrier-${id}`,
    '1.0.0',
    { ...bundles, ...named },
    { 'node_modules/in-bundle': inBundle },
  );
  await pub(`opt2-ok-${id}`, '1.0.0', { dependencies: { [T]: tv } });
  await pub(`peer-opt-${id}`, '1.0.0', {
    peerDependencies: { [T]: tv },
    peerDependenciesMeta: { [T]: { optional: true } },
  });
  const p = { [P]: pv };
  const o = (n: string) => ({ [n]: '1.0.0' });
  const shapes: Record<string, (w: When) => Step> = {
    need: (w) => ({ deps: p, optional: o(`opt-${w}-${id}`) }),
    self: (w) => ({ deps: p, optional: o(`opt-self-${w}-${id}`) }),
    both: (w) => ({ deps: { ...p, [T]: tv }, optional: o(`opt-${w}-${id}`) }),
    two: (w) => ({ deps: p, optional: { ...o(`opt-${w}-${id}`), ...o(`opt2-ok-${id}`) } }),
    peerOpt: (w) => ({ deps: { ...p, ...o(`peer-opt-${id}`) }, optional: o(`opt-${w}-${id}`) }),
    mid: (w) => ({ deps: p, optional: o(`opt-mid-${w}-${id}`) }),
    ownerGoes: (w) => ({ deps: { [T]: tv }, optional: o(`opt-p-${w}-${id}`) }),
    ...Object.fromEntries(
      ['bfull', 'bnested', 'bmissing', 'bunlisted'].map((k) => [
        k,
        (w: When) => ({ deps: p, optional: o(`opt-${k}-${w}-${id}`) }),
      ]),
    ),
    binner: (w) => ({ deps: { ...p, ...o(`req-binner-${w}-${id}`) } }),
    bvia: (w) => ({ deps: p, optional: o(`opt-bvia-${w}-${id}`) }),
    bpeer: (w) => ({ deps: p, optional: o(`opt-bpeer-${w}-${id}`) }),
    bpeeropt: (w) => ({ deps: p, optional: o(`opt-bpeeropt-${w}-${id}`) }),
    bothGo: (w) => ({ deps: { extra: '1.0.0' }, optional: o(`opt-both-${w}-${id}`) }),
    pOptional: (w) => ({ deps: {}, optional: { ...p, ...o(`opt-${w}-${id}`) } }),
  };
  const add = (n: string, steps: Step[]) => forms.push({ id: `${id}/${n}`, cmd, steps });
  add('alone', [{ deps: p }]);
  for (const [shape, make] of Object.entries(shapes))
    for (const w of WHEN) {
      const s = make(w);
      add(`${shape}/${w}/install`, [s]);
      add(`${shape}/${w}/again`, [s, s]);
      add(`${shape}/${w}/ci`, [s, { ...s, ci: true }]);
      add(`${shape}/${w}/install-X`, [s, { ...s, deps: { ...s.deps, extra: '1.0.0' } }]);
      if (!s.deps.extra) {
        const x = { ...s, deps: { ...s.deps, extra: '1.0.0' } };
        add(`${shape}/${w}/uninstall-X`, [x, { ...s, uninstall: ['extra'] }]);
      }
      if (w !== 'ok') {
        add(`${shape}/ok-then-${w}`, [make('ok'), s]);
        if (shape === 'need') add(`${shape}/alone-then-${w}`, [{ deps: p }, s]);
      } else {
        const uninstall = Object.keys(s.optional ?? { [`req-binner-${w}-${id}`]: '' });
        add(`${shape}/uninstall-opt`, [s, { deps: s.optional ? s.deps : p, uninstall }]);
      }
      if (
        [
          'need',
          'self',
          'ownerGoes',
          'peerOpt',
          'bfull',
          'bnested',
          'bmissing',
          'bunlisted',
          'binner',
          'bvia',
          'bpeer',
          'bpeeropt',
        ].includes(shape)
      )
        for (const n of ['a-witness', 'witness'])
          for (const e of ['install', 'postinstall']) {
            const W = o(`${n}-${e}-${cmd}`);
            add(`${shape}/${w}/W-req-${n}-${e}`, [{ ...s, deps: { ...s.deps, ...W } }]);
            if (shape === 'need')
              add(`${shape}/${w}/W-opt-${n}-${e}`, [{ ...s, optional: { ...s.optional, ...W } }]);
          }
    }
}
export async function serve() {
  let origin = '';
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(req.url ?? '/').slice(1);
    const of = /^(.+)\/-\/.+\.tgz$/.exec(path)?.[1];
    const entry = published.get(of ?? path);
    if (!entry) return res.writeHead(404).end('{}');
    if (of) return /-tar-/.test(of) ? res.writeHead(500).end() : res.end(entry.bytes);
    const v = entry.manifest.version as string;
    res.end(
      JSON.stringify({
        name: path,
        'dist-tags': { latest: v },
        versions: {
          [v]: {
            ...entry.manifest,
            dist: {
              tarball: `${origin}/${path}/-/${v}.tgz`,
              integrity: await computeIntegrity(entry.bytes),
            },
          },
        },
      }),
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
export const manifestText = (s: Step) =>
  JSON.stringify({
    name: 'app',
    version: '1.0.0',
    dependencies: s.deps,
    optionalDependencies: s.optional ?? {},
  });
export const ownerIn = (t: string) => /\.\.\/((?:@[^/]+\/)?[^/]+)\//u.exec(t)?.[1] ?? t;
/** `ONLY`: a pattern of ids; `SHARD`: `k/n`. */
export async function pool<T>(n: number, run: (form: Form) => Promise<T>) {
  const only = new RegExp(process.env.ONLY ?? '');
  const [k, of] = (process.env.SHARD ?? '0/1').split('/').map(Number) as [number, number];
  const todo = forms.filter(({ id }) => only.test(id)).filter((_, i) => i % of === k);
  const out: Record<string, T> = {};
  const worker = async () => {
    for (let form = todo.shift(); form; form = todo.shift()) out[form.id] = await run(form);
  };
  await Promise.all(Array.from({ length: n }, worker));
  return out;
}
