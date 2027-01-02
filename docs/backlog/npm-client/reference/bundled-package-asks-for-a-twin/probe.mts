// pnpm exec tsx probe.mts [--output, what each install prints]: who holds the command of a replaced package when a package inside another's tarball needs
// the twin; npm 11.21.3 beside rifty, over one local registry, two installs each. Set TMPDIR first, to a directory
// outside a checkout (docs/process/rules/temp-files.md): npm runs there, with a cache and a home of its own.
import {
  SASS_TRIGGER_VERSION as V,
  loadOfficialSassEntries,
} from '../../../../../packages/npm-client/src/_test-fixtures/sass-embedded-substitution.ts';
import { npmBesideRifty } from '../../../../../tests/integration/fixtures/npm-beside-rifty.ts';

if (!process.env.TMPDIR) throw new Error('TMPDIR is not set');
const ROLLUP = '4.30.0';
const WASM = '@rollup/wasm-node';
const bin = (command: string) => ({ bin: { [command]: 'index.js' } });
const published: Record<string, Record<string, object>> = {
  'sass-embedded': {
    [V]: {
      ...bin('sass'),
      dependencies: { '@bufbuild/protobuf': '^2.5.0', immutable: '^5.1.5', rxjs: '^7.4.0' },
      optionalDependencies: { 'sass-embedded-all-unknown': V, 'sass-embedded-linux-x64': V },
    },
  },
  'sass-embedded-all-unknown': {
    [V]: { dependencies: { sass: V }, cpu: ['!arm', '!arm64', '!x64'] },
  },
  'sass-embedded-linux-x64': { [V]: { os: ['linux'], cpu: ['x64'] } },
  '@bufbuild/protobuf': { '2.12.0': {} },
  rxjs: { '7.8.2': {} },
  '@parcel/watcher': { '2.5.1': {} },
  rollup: { [ROLLUP]: bin('rollup') },
  [WASM]: { [ROLLUP]: bin('rollup') },
  'in-bundle': { '1.0.0': {} },
};
const archives: Record<string, Uint8Array> = {};
for (const { manifest, tarball } of await loadOfficialSassEntries()) {
  const { dist: _, name, version, ...fields } = manifest;
  published[name] = { [version]: fields };
  archives[`${name}@${version}`] = tarball;
}
const projects = [
  { command: 'sass', replaced: { 'sass-embedded': V }, twin: 'sass', version: V },
  { command: 'rollup', replaced: { rollup: ROLLUP }, twin: WASM, version: ROLLUP },
];
/** `in-bundle` needs the twin: in the tarball too, or not; named in `dependencies`, or only bundled. */
const tarballs = { complete: [true, true], incomplete: [false, true], unnamed: [false, false] };
const rows = projects.flatMap((project) =>
  Object.entries(tarballs).flatMap(([tarball, [carriesTwin, isNamed]]) =>
    ['installs', 'preinstall', 'postinstall'].map((fails) => {
      const { command, twin, version } = project;
      const name = `${command}-${tarball}-${fails}`;
      const inside = carriesTwin ? { bundled: { [twin]: { version, ...bin(command) } } } : {};
      published[name] = {
        '1.0.0': {
          bundleDependencies: ['in-bundle'],
          bundled: { 'in-bundle': { dependencies: { [twin]: version }, ...inside } },
          ...(isNamed && { dependencies: { 'in-bundle': '1.0.0' } }),
          ...(fails !== 'installs' && { scripts: { [fails]: 'exit 1' } }),
        },
      };
      return { ...project, name };
    }),
  ),
);
const both = await npmBesideRifty(published, archives);
console.log(
  `node ${process.version}\n.bin/<command> after \`npm install\`, and after the same again`,
);
for (const { command, replaced, name } of rows) {
  const manifest = JSON.stringify({
    ...{ name: 'app', version: '1.0.0', dependencies: replaced },
    optionalDependencies: { [name]: '1.0.0' },
  });
  const held: string[] = [];
  for (const project of [await both.npmProject(), await both.riftyProject('coi')]) {
    await project.write({ 'package.json': manifest });
    const steps: string[] = [];
    for (const _ of [1, 2]) {
      const { code, output, commands } = await project.run('npm install');
      if (process.argv.includes('--output')) console.log(output);
      steps.push(
        `${commands[`node_modules/.bin/${command}`] ?? 'none'}${code ? ` (exit ${code})` : ''}`,
      );
    }
    held.push(steps.join(', '));
  }
  console.log(`${name.padEnd(30)} npm ${held[0]!.padEnd(30)} rifty ${held[1]}`);
}
await both.close();
