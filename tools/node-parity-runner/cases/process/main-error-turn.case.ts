import type { ParityCase } from '../../src/types.ts';

/**
 * A main's own error reaches its listeners, or ends the program, so many promise jobs after the throw:
 * one job sooner or later and an `exit()` the program had queued loses, or wins, where Node's does not.
 * Not here: a throw behind a top-level `await` (backlog `main-error-behind-await-is-told-late`).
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
const mains = Object.keys(files)
  .map((path) => path.slice('project/'.length))
  .filter((name) => !['empty.mjs', 'dependency.mjs'].includes(name));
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
