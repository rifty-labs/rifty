import type { ParityCase } from '../../src/types.ts';

/**
 * A main's own error reaches its listeners, or ends the program, so many promise jobs after the throw:
 * one job sooner or later and an `exit()` the program had queued loses, or wins, where Node's does not.
 * Not here: a throw behind a top-level `await` (backlog `main-error-turn`).
 */
const QUEUED = `
const seen = [];
let job = Promise.resolve();
for (let i = 1; i <= 12; i++) job = job.then(() => { seen.push(i); });
process.on('exit', () => console.log('jobs', seen.length));
`;
const THROWS = "throw new Error('boom');";
const LISTENS = (event: string) =>
  `process.on('${event}', (error) => console.log('${event}', error.message, seen.length));`;
const EXITS = `Promise.resolve().finally(() => {}).then(() => process.exit(5));\n${THROWS}`;
const files: Record<string, string> = {
  'project/empty.mjs': '',
  'project/dependency.mjs': 'export {};',
};
for (const kind of ['mjs', 'cjs']) {
  files[`project/ends.${kind}`] = QUEUED + THROWS;
  files[`project/uncaught.${kind}`] = QUEUED + LISTENS('uncaughtException') + THROWS;
  files[`project/rejected.${kind}`] = QUEUED + LISTENS('unhandledRejection') + THROWS;
  files[`project/exits.${kind}`] = EXITS;
}
files['project/linked.mjs'] = `import './dependency.mjs';${QUEUED}${THROWS}`;
// Where in the graph it is thrown, or awaited before, changes nothing.
files['project/awaits.mjs'] = 'await 0;';
files['project/throws.mjs'] = QUEUED + THROWS;
files['project/behind.mjs'] = `import './awaits.mjs';${QUEUED}${THROWS}`;
files['project/behind-exits.mjs'] = `import './awaits.mjs';${EXITS}`;
files['project/beside.mjs'] = "import './awaits.mjs'; import './throws.mjs';";
files['project/above.mjs'] = "import './throws.mjs'; import './awaits.mjs';";
files['project/over-common.mjs'] = "import './ends.cjs';";
// Two that throw; an error a caught `import()` has thrown before, the same value again.
files['project/throws-too.mjs'] = "import './awaits.mjs'; throw new Error('too');";
files['project/waits-throws.mjs'] = `import './awaits.mjs';${QUEUED}${THROWS}`;
files['project/two.mjs'] = "import './waits-throws.mjs'; import './throws-too.mjs';";
files['project/caught.mjs'] = "await import('./text.mjs').catch(() => {});";
files['project/text.mjs'] = `${QUEUED}throw 'text';`;
files['project/again.mjs'] = `import './caught.mjs';${QUEUED}throw 'text';`;
files['project/cached.mjs'] = `import './caught.mjs'; import './queues.mjs'; import './text.mjs';`;
files['project/queues.mjs'] = QUEUED;
files['project/nan.mjs'] = `${QUEUED}throw NaN;`;
const mains = Object.keys(files)
  .map((path) => path.slice('project/'.length))
  .filter(
    (name) =>
      !['empty', 'dependency', 'awaits', 'queues', 'caught'].includes(name.split('.')[0] as string),
  );
const lines = mains.flatMap((name) => [[name], ['--import', './empty.mjs', name]]);

export default {
  setup: { files },
  cwd: '/project',
  code: `
const { spawn } = require('node:child_process');
const run = (args) => new Promise((resolve) => {
  const child = spawn('node', args, { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.on('close', (code) => { console.log(args.join(' '), code, out.trim().replaceAll('\\n', ', ')); resolve(); });
});
(async () => { for (const args of ${JSON.stringify(lines)}) await run(args); })();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: lines.length,
} satisfies ParityCase;
