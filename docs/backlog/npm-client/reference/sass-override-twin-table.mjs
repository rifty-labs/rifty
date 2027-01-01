// Prints sass-override-twin-table.md from the two outputs of sass-override-twin-probe.mts; nothing is typed by hand.
// Run from the repo root: node docs/backlog/npm-client/reference/sass-override-twin-table.mjs
import { readFileSync } from 'node:fs';

const read = (name) =>
  readFileSync(new URL(name, import.meta.url), 'utf8')
    .split('\nOutput of')[0]
    .split('\n\n')
    .slice(1)
    .map((block) => {
      const of = (pattern) => pattern.exec(block)?.slice(1) ?? [];
      const [id, title, manifest] = of(/^(\S+) (.*?): (\{.*\})$/m);
      const [npmLock, npmCi, npmRequire] = of(
        /^ {2}npm: install ok, lock (.*); npm ci (.*); require (.*)$/m,
      );
      const tier = (name) => {
        const own = (pattern) => new RegExp(`^  rifty ${name}: ${pattern}$`, 'm').exec(block);
        const fresh = own(
          'npm install (.*), lock (.*), require (.*); host npm ci on that lock (.*)',
        );
        const over = own("over npm's lock: npm install (.*), lock (.*), require (.*); npm ci (.*)");
        if (!fresh || !over) throw new Error(`${id} ${name}: unread`);
        return [...fresh.slice(1), ...over.slice(1)];
      };
      const [coi, noCoi] = [tier('coi'), tier('no-coi')];
      if (!npmLock || JSON.stringify(coi) !== JSON.stringify(noCoi))
        throw new Error(`${id}: unread, or COI and no-COI differ`);
      const [install, lock, require, hostCi, over, fate, , ci] = coi;
      const differs = of(/^ {2}differs: lock entries (.*); node_modules npm: /m)[0] ?? '-';
      const rules = JSON.parse(manifest).overrides;
      const dropped = fate.includes('dropped');
      return {
        id,
        title,
        manifest,
        rules,
        npmLock,
        npmCi,
        npmRequire,
        install,
        lock,
        require,
        hostCi,
        over,
        dropped,
        ci,
        differs,
      };
    });
const main = read('sass-override-twin-probe.out');
const prototype = new Map(
  read('sass-override-twin-probe-prototype.out').map((form) => [form.id, form]),
);
const cell = (text) => text.replaceAll('|', '\\|');
const row = (cells) => `| ${cells.map(cell).join(' | ')} |`;
const over = (form) =>
  form.over === 'ok' ? `ok, npm's sass entries ${form.dropped ? 'dropped' : 'kept'}` : form.over;
const table = (head, rows) => [row(head), row(head.map(() => '---')), ...rows.map(row)].join('\n');

console.log(`# \`sass\` beside \`sass-embedded\`: forms, npm 11.21.3 against rifty

Printed by \`sass-override-twin-table.mjs\` from \`sass-override-twin-probe.out\` (main) and
\`sass-override-twin-probe-prototype.out\`; do not edit. Every row: rifty COI = no-COI (the script fails otherwise).

## Counts
`);
/** No `sass-embedded` beside the alias. */
const control = (form) => {
  const { dependencies, devDependencies } = JSON.parse(form.manifest);
  return alias(form) && !{ ...dependencies, ...devDependencies }['sass-embedded'];
};
const alias = (form) => form.manifest.includes('npm:sass-embedded@');
const plain = main.filter((form) => form.rules && !alias(form));
const aliases = main.filter((form) => alias(form) && !control(form));
const refused = (text) => text.startsWith('exit');
const count = (forms, pick) => `${forms.filter(pick).length} of ${forms.length}`;
console.log(`Rules for \`sass\`, no alias:
- some \`npm ci\` refuses the other's lock: ${count(plain, (f) => refused(f.hostCi) || refused(f.ci))}
- the host's \`npm ci\` refuses rifty's lock: ${count(plain, (f) => refused(f.hostCi))}
- rifty's \`npm ci\` refuses npm's lock: ${count(plain, (f) => refused(f.ci))}
- rifty's \`npm install\` over npm's lock drops npm's \`sass\` entries and ends 0: ${count(plain, (f) => f.over === 'ok' && f.dropped)}

The alias \`sass\` → \`npm:sass-embedded@…\` beside \`sass-embedded\` (the control row is not counted):
- rifty's fresh \`npm install\` fails: ${count(aliases, (f) => refused(f.install))}
- rifty's \`npm install\` over npm's lock fails: ${count(aliases, (f) => refused(f.over))}
- rifty's \`npm ci\` on npm's lock fails: ${count(aliases, (f) => refused(f.ci))}

## Main
`);
console.log(
  table(
    [
      'form',
      'package.json',
      "npm's lock",
      'rifty: fresh install',
      "host `npm ci` on rifty's lock",
      "rifty: install over npm's lock",
      "rifty: `npm ci` on npm's lock",
    ],
    main.map((f) => [
      `${f.id} ${f.title}${control(f) ? ' (control: no sass-embedded beside)' : ''}`,
      `\`${f.manifest}\``,
      f.npmLock,
      f.install,
      f.hostCi,
      over(f),
      f.ci,
    ]),
  ),
);
console.log(`
## What \`require('sass')\` finds, and rifty's fresh lock against npm's (COI; integrity / resolved aside)
`);
console.log(
  table(
    ['form', 'npm', 'rifty', 'lock entries that differ'],
    main.map((f) => [f.id, f.npmRequire, f.require, f.differs]),
  ),
);
console.log(`
## With the prototype
`);
console.log(
  table(
    [
      'form',
      'fresh install',
      "host `npm ci` on rifty's lock",
      "install over npm's lock",
      "`npm ci` on npm's lock",
      '`require`: npm / rifty',
    ],
    main.map(({ id }) => {
      const f = prototype.get(id);
      return [id, f.install, f.hostCi, over(f), f.ci, `${f.npmRequire} / ${f.require}`];
    }),
  ),
);
