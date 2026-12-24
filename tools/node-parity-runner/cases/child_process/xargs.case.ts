import type { ParityCase } from '../../src/types.ts';

/** `xargs` in a line: what it starts are real Node children that read `/dev/null`. */
export default {
  setup: {
    files: {
      'project/show.js': `
let text = '';
process.stdin.on('data', (d) => { text += d; });
process.stdin.on('end', () => {
  console.log(JSON.stringify(process.argv.slice(2)), JSON.stringify(text), process.stdin.isTTY === true);
  process.exit(process.argv.includes('three') ? 3 : 0);
});
`,
    },
  },
  cwd: '/project',
  code: `
const cp = require('node:child_process');
const run = (line, input = '') => new Promise((resolve) => {
  const child = cp.spawn(line, { shell: true });
  const text = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name].on('data', (d) => { text[name] += d; });
  child.on('close', (code, signal) => {
    console.log(line, code, signal, JSON.stringify(text));
    resolve();
  });
  child.stdin.end(input);
});
(async () => {
  await run('echo one two three | xargs -n1 node show.js');
  await run("printf 'a b\\nc d\\n' | xargs -I{} echo '<{}>'");
  await run('xargs -n2 node show.js', 'a "b c" d');
  await run('xargs -0 echo', 'a b\0c');
  await run('xargs -r echo no');
  await run('xargs nosuch', 'a');
  await run('xargs echo', "it's");
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 5,
} satisfies ParityCase;
