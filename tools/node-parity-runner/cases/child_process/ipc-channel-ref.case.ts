import type { ParityCase } from '../../src/types.ts';

/**
 * `channel.ref()` / `unref()`: a fork child's channel holds it for a `'message'` or `'disconnect'`
 * listener until either is called; the parent's holds the parent until `unref()`.
 */
const HOLDS = {
  listener: "process.on('message', () => {}); setTimeout(() => process.disconnect(), 300).unref();",
  off: "const f = () => {}; process.on('message', f); process.off('message', f);",
  removeAllListeners: "process.on('message', () => {}); process.removeAllListeners('message');",
  'once, called': "process.once('message', () => {}); process.emit('message', 1);",
  unref: "process.on('message', () => {}); process.channel.unref();",
  ref: 'process.channel.ref(); setTimeout(() => process.channel.unref(), 300);',
  'unref first':
    "process.channel.unref(); process.on('message', () => {}); setTimeout(() => process.exit(), 300).unref();",
  'unref, ref':
    "process.on('message', () => {}); process.channel.unref(); process.channel.ref(); setTimeout(() => process.disconnect(), 300).unref();",
  'ref outlives listener':
    "const f = () => {}; process.channel.ref(); process.on('message', f); process.off('message', f); setTimeout(() => process.disconnect(), 300).unref();",
  'disconnect listener':
    "process.on('disconnect', () => {}); setTimeout(() => process.disconnect(), 300).unref();",
};

export default {
  setup: {
    files: {
      'project/child.cjs': `
const start = Date.now();
process.on('exit', () => console.log(process.argv[2], Date.now() - start > 250));
switch (process.argv[2]) {
${Object.entries(HOLDS)
  .map(([name, body]) => `  case ${JSON.stringify(name)}: { ${body} break; }`)
  .join('\n')}
}
`,
      'project/idle.cjs': "process.on('message', () => {});",
      // The child outlives its parent's interest: only `channel.unref()` lets this process end.
      'project/holder.cjs': `
const child = require('node:child_process').fork('idle.cjs');
child.unref();
if (process.argv[2] === 'unref') child.channel.unref();
else setTimeout(() => { console.log('held'); child.disconnect(); }, 200).unref();
process.on('exit', () => console.log(process.argv[2], 'parent ends', child.connected));
`,
    },
  },
  cwd: '/project',
  code: `
const { fork, spawn } = require('node:child_process');
const run = (start) => new Promise((resolve) => {
  const child = start();
  let out = '';
  for (const pipe of [child.stdout, child.stderr]) pipe.on('data', (d) => { out += d; });
  // Its last output can come after 'exit'.
  child.on('close', (code) => resolve(out + code));
});
(async () => {
  const c = fork('idle.cjs');
  console.log(c.channel.constructor.name, typeof c.channel.on, c.channel.ref(), c.channel.unref(), c.channel.ref());
  c.disconnect();
  console.log(c.channel);
  const names = ${JSON.stringify(Object.keys(HOLDS))};
  console.log((await Promise.all(names.map((name) => run(() => fork('child.cjs', [name], { silent: true }))))).join('\\n'));
  for (const mode of ['ref', 'unref']) console.log(await run(() => spawn('node', ['holder.cjs', mode])));
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 13,
} satisfies ParityCase;
