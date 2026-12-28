/**
 * A call without a `signal`: each of `readFile`/`writeFile`/`appendFile`, callback and promise, by
 * path and by fd, fails and prints its error's stack as function name + file basename per frame (no
 * paths, no positions: they differ between checkouts). Pinned per host (`NO_SIGNAL_STACKS_*`). Every
 * row is origin/main's (measured `784e4398c`, PR #494) but these, towards Node: a callback's error has no
 * frames, as Node's (made in C++); rifty's frames of the isolate are `node:internal/rifty` (ADR-0445 2026-12-26);
 * `promises.readFile`/`promises.writeFile` of a number are refused at the call (`ERR_INVALID_ARG_TYPE`,
 * as Node; main: `EBADF` / a code-less `TypeError`); `writeFile` of an unopened fd fails `EBADF`, as Node
 * (main: a code-less `TypeError`; PR #728). The program's own nameless functions have no name in
 * the isolate, as in Node (main: `eval`; ADR-0683). PR #728 moved the fd core to `fs-fd.ts`/`fs-fd-sync.ts`:
 * in-process frames name those files. The isolate bundle's suffix on `invalidArgType`
 * prints as `#` (that name only); any other frame change, or a bundler-chosen name, turns it red.
 */
export const NO_SIGNAL_STACKS_PROGRAM = `const fs = require('node:fs');
const frames = (e) =>
  String(e.stack)
    .split('\\n')
    .slice(1)
    .map((l) => {
      const m = /^\\s*at (?:(.*?) \\()?(.*?)(?::\\d+)*\\)?$/.exec(l);
      if (!m) return '?';
      const file = m[2].split(/[\\\\/]/).pop();
      // The isolate bundle's copy suffix on rifty's \`invalidArgType\` (\`invalidArgType4\`) as \`#\`; no other name.
      return (m[1] || '<anon>').replace(/^invalidArgType\\d+$/, 'invalidArgType#') + ' ' + file;
    })
    .filter((f) => !f.endsWith(' main.js') && !f.startsWith('node:'));
const rows = [
  ['readFile', (cb) => fs.readFile('missing.txt', cb)],
  ['readFile fd', (cb) => fs.readFile(1e6, cb)],
  ['writeFile', (cb) => fs.writeFile('no/f.txt', 'x', cb)],
  ['writeFile fd', (cb) => fs.writeFile(1e6, 'x', cb)],
  ['appendFile', (cb) => fs.appendFile('no/f.txt', 'x', cb)],
  ['promises.readFile', (cb) => fs.promises.readFile('missing.txt').then(() => cb(null), cb)],
  ['promises.writeFile', (cb) => fs.promises.writeFile('no/f.txt', 'x').then(() => cb(null), cb)],
  ['promises.appendFile', (cb) => fs.promises.appendFile('no/f.txt', 'x').then(() => cb(null), cb)],
  ['promises.readFile fd', (cb) => fs.promises.readFile(1e6).then(() => cb(null), cb)],
  ['promises.writeFile fd', (cb) => fs.promises.writeFile(1e6, 'x').then(() => cb(null), cb)],
];
(async () => {
  for (const [name, run] of rows) {
    const e = await new Promise((resolve) => run(resolve));
    console.log(name + ' ' + (e && e.code) + ': ' + frames(e).join(' | '));
  }
})();
`;

/** In-process (`runInRifty`). */
export const NO_SIGNAL_STACKS_INPROC =
  'readFile ENOENT: \nreadFile fd EBADF: \nwriteFile ENOENT: \nwriteFile fd EBADF: \nappendFile ENOENT: \npromises.readFile ENOENT: fsError fs-errors.ts | toNodeFsError fs-errors.ts | Module.withSyscall fs-errors.ts | readFileSync fs.ts | <anon> fs.ts | Immediate.<anonymous> fs-io-turn.ts | Module.runInFrame async-context.ts | runImmediate timers.ts | runImmediateTurn timers.ts | Immediate.<anonymous> timers.ts\npromises.writeFile ENOENT: fsError fs-errors.ts | toNodeFsError fs-errors.ts | Module.withSyscall fs-errors.ts | writeFileImpl fs.ts | writeFileSync fs.ts | <anon> fs.ts | Immediate.<anonymous> fs-io-turn.ts | Module.runInFrame async-context.ts | runImmediate timers.ts | runImmediateTurn timers.ts\npromises.appendFile ENOENT: fsError fs-errors.ts | toNodeFsError fs-errors.ts | Module.withSyscall fs-errors.ts | Module.openPreflight fs-fd-sync.ts | writeFileImpl fs.ts | writeFileSync fs.ts | <anon> fs.ts | Immediate.<anonymous> fs-io-turn.ts | Module.runInFrame async-context.ts | runImmediate timers.ts\npromises.readFile fd ERR_INVALID_ARG_TYPE: Module.invalidArgType node-received.ts | validatedPath fs-arguments.ts | Object.readFile fs-arguments.ts | <anon> fs.ts | Object.readFile fs.ts | new Promise <anonymous>\npromises.writeFile fd ERR_INVALID_ARG_TYPE: Module.invalidArgType node-received.ts | validatedPath fs-arguments.ts | Object.writeFile fs-arguments.ts | <anon> fs.ts | Object.writeFile fs.ts | new Promise <anonymous>\n';

/** Isolate guest (`runCode`). */
export const NO_SIGNAL_STACKS_ISOLATE =
  'readFile ENOENT: \nreadFile fd EBADF: \nwriteFile ENOENT: \nwriteFile fd EBADF: \nappendFile ENOENT: \npromises.readFile ENOENT: fsError rifty | toNodeFsError rifty | withSyscall rifty | readFileSync rifty | <anon> rifty | Immediate.<anonymous> rifty | runInFrame rifty | runImmediate rifty | runImmediateTurn rifty | <anon> rifty\npromises.writeFile ENOENT: fsError rifty | toNodeFsError rifty | withSyscall rifty | writeFileImpl rifty | writeFileSync rifty | <anon> rifty | Immediate.<anonymous> rifty | runInFrame rifty | runImmediate rifty | runImmediateTurn rifty\npromises.appendFile ENOENT: fsError rifty | toNodeFsError rifty | withSyscall rifty | openPreflight rifty | writeFileImpl rifty | writeFileSync rifty | <anon> rifty | Immediate.<anonymous> rifty | runInFrame rifty | runImmediate rifty\npromises.readFile fd ERR_INVALID_ARG_TYPE: invalidArgType# rifty | validatedPath rifty | Object.readFile rifty | <anon> rifty | Object.readFile rifty | <anon> [eval] | e [eval] | new Promise <anonymous> | <anon> [eval]\npromises.writeFile fd ERR_INVALID_ARG_TYPE: invalidArgType# rifty | validatedPath rifty | Object.writeFile rifty | <anon> rifty | Object.writeFile rifty | rows [eval] | e [eval] | new Promise <anonymous> | <anon> [eval]\n';
