/** Global installs by a program, beside a project that must not notice. */
import { withNpm } from './scenario.ts';
import { answer } from './scripts.ts';

const GLOBAL = `const cp = require('node:child_process');
const fs = require('node:fs');
const run = (line) => new Promise((resolve) => cp.exec(line, (error, stdout, stderr) =>
  resolve([line, error ? error.code : 0, stdout.replace(/ in \\S+\\n/, '\\n'), error?.code === 127 ? 'not found' : stderr])));
(async () => {
  const told = [];
  for (const line of ['npm i -g greets', 'greet a b', 'npm ls -g greets --json', 'npm install --location=global needed', 'npm rm -g greets', 'greet a'])
    told.push(await run(line));
  told.push(fs.readdirSync('.').filter((name) => name[0] !== '.').sort(), fs.readFileSync('package.json', 'utf8'));
  console.log(JSON.stringify(told));
})();
`;

export const FILES = {
  'package.json': '{"name":"app","version":"1.0.0"}',
  '.npmrc': 'update-notifier=false\nprogress=false\ncolor=false\naudit=false\nfund=false\n',
  'global.cjs': GLOBAL,
};

export const onNode = (): Promise<unknown> =>
  withNpm(FILES, answer, async (node) => JSON.parse((await node(['global.cjs'])).stdout), true);
