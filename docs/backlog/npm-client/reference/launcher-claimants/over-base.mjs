// Preload: the text `BASE` (a commit) has of `FILES` (product files, by spaces) in place of the tree's.
import { execFileSync } from 'node:child_process';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const { BASE, FILES } = process.env;
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const files = FILES.split(' ');
registerHooks({
  load(url, context, next) {
    const file = files.find((path) => url.split('?')[0] === `file://${root}${path}`);
    if (!file) return next(url, context);
    console.log(`${file} of ${BASE}`);
    const text = execFileSync('git', ['-C', root, 'show', `${BASE}:${file}`], { encoding: 'utf8' });
    const source = stripTypeScriptTypes(text, { mode: 'transform' });
    return { format: 'module', source, shortCircuit: true };
  },
});
