import type { ParityCase } from '../../src/types.ts';

const PROGRAM = `
const nodeModule = require('node:module');
const { stripTypeScriptTypes: strip } = nodeModule;
process.removeAllListeners('warning');
process.on('warning', (w) => console.log('warning', w.name, w.message));
const show = (...args) => {
  try { console.log(JSON.stringify(strip(...args))); } catch (e) {
    console.log(e.name, e.code, e.message, JSON.stringify(e.stack.split('\\n    at ')[0].replace(' [' + e.code + ']', '')));
  }
};
console.log(strip.name, strip.length, JSON.stringify(Object.getOwnPropertyDescriptor(nodeModule, 'stripTypeScriptTypes')));
const all = 'enum A { B }\\nconst a: number = A.B;\\nclass C { constructor(public x: number) {} }\\n';
show('const a: number = 1;');
show('const a: number = 1;', { sourceUrl: 'a.ts' });
show('const é: string = "日本";\\nlet x = é as string');
show('');
show(all);
show(all, { mode: 'transform' });
show(all, { mode: 'transform', sourceUrl: 'a.ts' });
show(all, { mode: 'transform', sourceMap: true, sourceUrl: 'a.ts' });
show('const a: = 1;', { sourceUrl: 'bad.ts' });
show(1); show(); show('', null); show('', []); show('', { mode: 'x' }); show('', { mode: 1 }); show('', { sourceMap: 1 });
show('', { sourceMap: true }); show('', { sourceUrl: 1 }); show('', { mode: undefined, sourceMap: undefined });
`;

/** `module.stripTypeScriptTypes` in both modes, its refusals and its one warning. */
const c: ParityCase = {
  // The guest's `process` is rifty's own here (the warning).
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: 1,
  nodeCliEval: { sequential: [{ label: 'strip', nodeArgv: ['-e', PROGRAM] }] },
};

export default c;
