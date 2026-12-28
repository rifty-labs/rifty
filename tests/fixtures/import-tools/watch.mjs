/** `tsx watch` of a program: edits what it imports, then stops it as Ctrl-C does. */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const version = (n) => writeFileSync('watched-value.ts', `export const value: number = ${n};\n`);
version(1);
writeFileSync(
  'watched.ts',
  "import { value } from './watched-value';\nconsole.log('run', value);\nsetInterval(() => {}, 1000);\n",
);
const tsx = ['node_modules/tsx/dist/cli.mjs', 'watch', '--clear-screen=false', 'watched.ts'];
const child = spawn(process.execPath, tsx, { stdio: ['ignore', 'pipe', 'inherit'] });
const seen = [];
child.stdout.on('data', (data) => {
  for (const [line] of `${data}`.matchAll(/run \d/g)) {
    seen.push(line);
    if (line === 'run 1') setTimeout(version, 500, 2);
    else child.kill('SIGINT');
  }
});
child.on('close', (code) => console.log('watched', seen.join(), code));
