/** Global installs by a program, beside a project that must not notice. */
import { withNpm } from './scenario.ts';
import { answer } from './scripts.ts';

const GLOBAL = `const cp = require('node:child_process');
const fs = require('node:fs');
const run = (line) => new Promise((resolve) => cp.exec(line, (error, stdout, stderr) =>
  resolve([line, error ? error.code : 0, /^npm (?:i|install|rm)|npm (?:i|rm) /.test(line) ? '' : stdout, error?.code === 127 ? 'not found' : stderr])));
(async () => {
  const told = [];
  await run('npm install tool@1.0.0');
  const project = () => ['package.json', 'package-lock.json', 'node_modules/tool/package.json'].map((name) => fs.readFileSync(name, 'utf8')).join();
  const before = project();
  for (const line of [
    'npm i -g greets', 'greet a b', 'npm ls -g greets --json',
    'npm install --location=global second', 'npm_config_location=global npm i greets', 'greet again',
    'NPM_CONFIG_GLOBAL=true npm i needed', 'npm i -g fetches', 'npm ls -g fetches --json',
    'npm rm -g greets', 'greet a',
  ])
    told.push(await run(line));
  told.push(project() === before);
  // The line goes before the environment, and it is the project's again.
  told.push(await run('npm_config_global=true npm rm --no-global tool'), JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies ?? {}, fs.existsSync('node_modules/tool'));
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
