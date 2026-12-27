import type { ParityCase } from '../../src/types.ts';

// A walk is one frame a directory: at this depth the program's own is the last of the ten.
export default {
  code: `
const fs = require('node:fs');
for (const root of ['from', 'to']) { fs.mkdirSync(root + '/a/a/a/a/a', { recursive: true }); fs.writeFileSync(root + '/a/a/a/a/a/file', root); }
function copyTree() { fs.cpSync('from', 'to', { recursive: true, force: false, errorOnExist: true }); }
try { copyTree(); } catch (error) { console.log(error.code, error.stack.includes('at copyTree')); }
`,
} satisfies ParityCase;
