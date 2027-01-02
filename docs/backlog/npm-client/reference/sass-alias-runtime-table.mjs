// Prints sass-alias-runtime-table.md from sass-alias-runtime-{node,coi,no-coi}.out; nothing typed by hand.
// Run from the repo root: node docs/backlog/npm-client/reference/sass-alias-runtime-table.mjs > docs/backlog/npm-client/reference/sass-alias-runtime-table.md
import { readFileSync } from 'node:fs';

const ESC = new RegExp(`${String.fromCharCode(27)}\\[[\\d;]*m`, 'g');
const read = (name) =>
  readFileSync(new URL(name, import.meta.url), 'utf8')
    .replace(ESC, '')
    .split(/^===== /m)
    .slice(1)
    .map((text) => {
      const [title, ...rest] = text.split('\n');
      // A run: `$ line`, `exit N`, `--- stdout`; the terminal echoes its own `$ line` inside stdout.
      const parts = rest
        .join('\n')
        .split(/^\$ (.*)\nexit (.*)\n--- stdout\n/m)
        .slice(1);
      const runs = {};
      for (let at = 0; at < parts.length; at += 3) {
        const [stdout, stderr = ''] = parts[at + 2].split(/^--- stderr\n/m);
        runs[parts[at].replace(/ --no-audit --no-fund$/, '')] = {
          exit: parts[at + 1],
          stdout,
          stderr,
        };
      }
      return { title, runs };
    });
const first = (text, pattern) =>
  text
    .split('\n')
    .find((line) => pattern.test(line))
    ?.trim();
const cut = (text) => (text.length > 110 ? `${text.slice(0, 110)}…` : text);
function steps({ runs }) {
  const probe = runs['node probe.cjs'];
  const said = (what) => first(probe.stdout, new RegExp(`^${what} `));
  const failed = said('require threw');
  const compile = said('compile');
  const compiled = said('compileAsync');
  const ends = first(probe.stdout + probe.stderr, /^Error: /);
  const cli = (line) => {
    const run = runs[line];
    const all = `${run.stdout}${run.stderr}`.trim();
    const why = first(all, /Error|Not implemented|No such file/);
    return `exit ${run.exit}, ${all ? (why ? cut(why) : 'output') : 'no output'}`;
  };
  return {
    require: failed ? `throws: ${cut(failed.replace('require threw ', ''))}` : 'ok',
    compile: failed ? '-' : /^compile "/.test(compile ?? '') ? 'ok' : cut(compile ?? '?'),
    compileAsync: failed
      ? '-'
      : /^compileAsync "/.test(compiled ?? '')
        ? 'ok'
        : compiled
          ? cut(compiled)
          : `program ends, exit ${probe.exit}: ${cut(ends ?? '?')}`,
    'npx sass in.scss': cli('npx sass --no-source-map in.scss'),
    'node_modules/.bin/sass --version': cli('node_modules/.bin/sass --version'),
    "cause: a failed execFileSync as the CLI's catch sees it": cut(
      first(runs['node cause.cjs'].stdout, /^execFileSync threw/) ?? '-',
    ),
  };
}
const sides = {
  Node: read('sass-alias-runtime-node.out'),
  COI: read('sass-alias-runtime-coi.out'),
  'no-COI': read('sass-alias-runtime-no-coi.out'),
};
console.log('# `"sass": "npm:sass-embedded@<v>"` alone in devDependencies: what a program gets\n');
console.log(
  'Node: npm 11.21.3, Node 24.16.0 (`sass-alias-runtime-node.mjs`); COI, no-COI: rifty (`sass-alias-runtime.spec.ts`). Real tarballs, package code runs.\n',
);
for (const [index, node] of sides.Node.entries()) {
  const at = (side) => sides[side][index];
  console.log(`## ${node.title.replace(/^Node /, '')}\n`);
  console.log('| step | Node | COI | no-COI |');
  console.log('| --- | --- | --- | --- |');
  const install = (side) => {
    const run = Object.values(at(side).runs)[0];
    const lock = /; (lock: .*)$/.exec(at(side).title)?.[1];
    return `exit ${run.exit}${lock ? `; ${lock}` : ''}`;
  };
  console.log(`| install | ${['Node', 'COI', 'no-COI'].map(install).join(' | ')} |`);
  const rows = Object.fromEntries(Object.keys(sides).map((side) => [side, steps(at(side))]));
  for (const step of Object.keys(rows.Node))
    console.log(
      `| ${step} | ${Object.keys(sides)
        .map((side) => rows[side][step].replaceAll('|', '\\|'))
        .join(' | ')} |`,
    );
  console.log();
}
