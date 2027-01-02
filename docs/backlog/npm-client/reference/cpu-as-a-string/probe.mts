// pnpm exec tsx <this>, from the root of a checkout, TMPDIR set (rifty's skip warnings print before their cell line). A package `p` whose `cpu` is a string or a list, as a
// dependency or an optional one: `npm install` by npm 11.21.3 on this machine (x64) and by rifty's `npm` (its shell
// command in Node: tests/integration/fixtures/npm-beside-rifty.ts, not a browser), each tier.
import { arch } from 'node:os';

const R = process.cwd();
const { npmBesideRifty } = await import(`${R}/tests/integration/fixtures/npm-beside-rifty.ts`);
const CPUS: readonly (string | string[])[] = ['x64', ['x64'], 'wasm32', ['wasm32']];
const published = Object.fromEntries(
  CPUS.map((cpu, i) => [`p${i}`, { '1.0.0': { cpu, main: 'index.js' } }]),
);
const beside = await npmBesideRifty(published);
/** The first line that names a platform code or says it left a package out. */
const why = (output: string) =>
  output
    .split('\n')
    .find((l) => /EBADPLATFORM|ENATIVEUNSUPPORTED|skipped optional|Unsupported platform/.test(l))
    ?.trim()
    .slice(0, 200) ?? '-';
console.log(`# npm's host: ${process.platform} ${arch()}, Node ${process.version}`);
try {
  for (const [i, cpu] of CPUS.entries())
    for (const field of ['dependencies', 'optionalDependencies'])
      for (const [who, run] of [
        ['npm', beside.npm],
        ['rifty coi', beside.riftyOn('coi')],
        ['rifty no-coi', beside.riftyOn('no-coi')],
      ] as const) {
        const files = {
          'package.json': JSON.stringify({
            name: 'app',
            version: '1.0.0',
            [field]: { [`p${i}`]: '1.0.0' },
          }),
        };
        const r = await run(files, 'npm install');
        const placed = `node_modules/p${i}/package.json` in r.installed;
        console.log(
          [
            `cpu ${JSON.stringify(cpu)}`,
            field,
            who,
            `exit ${r.code}`,
            placed ? 'placed' : 'not placed',
            why(r.output),
          ].join(' | '),
        );
      }
} finally {
  await beside.close();
}
