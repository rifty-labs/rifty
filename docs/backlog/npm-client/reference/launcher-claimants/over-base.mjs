// Preload: the text `BASE` (a commit) has of `FILES` (product files, by spaces) in place of the tree's.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const { BASE, FILES } = process.env;
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const files = FILES.split(' ');
const text = (file) =>
  execFileSync('git', ['-C', root, 'show', `${BASE}:${file}`], { encoding: 'utf8' });
// A name with a slip in it would leave the tree's text in place, unsaid.
for (const file of files) {
  text(file);
  if (!existsSync(`${root}${file}`)) throw new Error(`no ${file} in the tree`);
}
registerHooks({
  load(url, context, next) {
    const file = files.find((path) => url.split('?')[0] === `file://${root}${path}`);
    if (!file) return next(url, context);
    console.log(`${file} of ${BASE}`);
    const source = stripTypeScriptTypes(text(file), { mode: 'transform' });
    return { format: 'module', source, shortCircuit: true };
  },
});
