// pnpm exec tsx <this>, from the root of a checkout, TMPDIR set. A script whose command has control characters (BEL,
// ESC, the C1 CSI U+009B): what npm 11.21.3 and rifty's `npm` (its shell command in Node:
// tests/integration/fixtures/npm-beside-rifty.ts, not a browser) print of it, as code points.
const R = process.cwd();
const { npmBesideRifty } = await import(`${R}/tests/integration/fixtures/npm-beside-rifty.ts`);
const beside = await npmBesideRifty({});

const marks = 'a\u0007b\u001bc\u009bd';
const scripts = {
  x: `echo ${marks} > /dev/null`,
  postinstall: `echo ${marks} > /dev/null`,
};
const files = { 'package.json': JSON.stringify({ name: 'app', version: '1.0.0', scripts }) };
/** The part between `a` and `d` of the first line that has it, code point by code point. */
const around = (text: string) => {
  const line = text.split('\n').find((l) => l.includes('a') && l.includes('d > /dev/null'));
  const part = line?.slice(line.indexOf('echo a') + 5, line.indexOf('d > /dev/null') + 1) ?? '';
  return [...part]
    .map((c) => (c >= ' ' && c <= '~' ? c : `U+${c.codePointAt(0)!.toString(16).padStart(4, '0')}`))
    .join(' ');
};

try {
  for (const [who, run] of [
    ['npm', beside.npm],
    ['rifty coi', beside.riftyOn('coi')],
    ['rifty no-coi', beside.riftyOn('no-coi')],
  ] as const)
    for (const [what, line] of [
      ['banner of npm run x, stdout', 'npm run x 2>/dev/null'],
      ['banner of the project postinstall at npm install, stdout', 'npm install 2>/dev/null'],
    ]) {
      const r = await run(files, line);
      console.log(
        [what, who, `exit ${r.code}`, `a…d: ${around(r.output) || 'not printed'}`].join(' | '),
      );
    }
} finally {
  await beside.close();
}
