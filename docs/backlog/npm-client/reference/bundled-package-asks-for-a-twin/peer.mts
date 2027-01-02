// pnpm exec tsx peer.mts: who holds `.bin/rollup` after `npm install`, and after the same again, when the failed
// optional packages need `@rollup/wasm-node` themselves, bundle a package that has it as a peer, or both. npm 11.21.3
// beside rifty, over one local registry. TMPDIR: as for `probe.mts`.
import { npmBesideRifty } from '../../../../../tests/integration/fixtures/npm-beside-rifty.ts';

if (!process.env.TMPDIR) throw new Error('TMPDIR is not set');
const ROLLUP = '4.30.0';
const WASM = '@rollup/wasm-node';
const bin = { [ROLLUP]: { bin: { rollup: 'index.js' } } };
const peer = { peerDependencies: { [WASM]: ROLLUP } };
const optionalPeer = { ...peer, peerDependenciesMeta: { [WASM]: { optional: true } } };
const fails = { scripts: { preinstall: 'exit 1' } };
const own = { [WASM]: ROLLUP };
const bundling = (inBundle: object, dependencies: object = {}) => ({
  '1.0.0': {
    bundleDependencies: ['in-bundle'],
    dependencies: { 'in-bundle': '1.0.0', ...dependencies },
    bundled: { 'in-bundle': inBundle },
    ...fails,
  },
});
const both = await npmBesideRifty({
  rollup: bin,
  [WASM]: bin,
  'in-bundle': { '1.0.0': {} },
  needs: { '1.0.0': { dependencies: own, ...fails } },
  'needs-and-peer': bundling(peer, own),
  'needs-and-optional-peer': bundling(optionalPeer, own),
  'optional-peer': bundling(optionalPeer),
});
const failed = [
  ['needs'],
  ['needs-and-peer'],
  ['needs-and-optional-peer'],
  ['needs', 'optional-peer'],
  ['optional-peer'],
];
console.log(`node ${process.version}`);
for (const names of failed) {
  const manifest = JSON.stringify({
    ...{ name: 'app', version: '1.0.0', dependencies: { rollup: ROLLUP } },
    optionalDependencies: Object.fromEntries(names.map((name) => [name, '1.0.0'])),
  });
  const held: string[] = [];
  for (const project of [await both.npmProject(), await both.riftyProject('coi')]) {
    await project.write({ 'package.json': manifest });
    const steps: string[] = [];
    for (const _ of [1, 2]) {
      const { code, commands } = await project.run('npm install');
      steps.push(
        `${commands['node_modules/.bin/rollup'] ?? 'none'}${code ? ` (exit ${code})` : ''}`,
      );
    }
    held.push(steps.join(', '));
  }
  console.log(`${names.join(' + ').padEnd(24)} npm ${held[0]!.padEnd(15)} rifty ${held[1]}`);
}
await both.close();
