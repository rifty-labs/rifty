import { runPrograms } from './run-programs.ts';

/** Compat modules.md, backlog runtime-js/domain-unhandled-rejections: Node's lines and rifty's. */
const declared = [
  ['d got executor', 'unhandled executor'],
  ['d got async', 'unhandled async'],
  ['d got later', 'unhandled later'],
  // Without a listener for `unhandledRejection` the process ends.
  ['d got nobody hears\nafter\nexit 0\nended 0 null', 'exit 1\nended 1 null'],
] as const;

export default {
  ...runPrograms({
    'heard.js': `const d = require('node:domain').create();
d.on('error', (e) => console.log('d got', e.message));
process.on('unhandledRejection', (e) => console.log('unhandled', e.message));
d.run(() => {
  new Promise((_, reject) => reject(new Error('executor')));
  (async () => { await null; throw new Error('async'); })();
  new Promise((_, reject) => setTimeout(reject, 5, new Error('later')));
});
`,
    'unheard.js': `const d = require('node:domain').create();
d.on('error', (e) => console.log('d got', e.message));
process.on('exit', (code) => console.log('exit', code));
d.run(() => { Promise.reject(new Error('nobody hears')); });
setTimeout(() => console.log('after'), 50);
`,
  }),
  nodeDeclared: (stdout: string): string =>
    declared.reduce((text, [node, rifty]) => {
      if (!text.includes(node)) throw new Error(`Node no longer prints ${node}`);
      return text.replace(node, rifty);
    }, stdout),
};
