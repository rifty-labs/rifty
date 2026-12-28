// `jest --watchAll` runs again for a write: what each of the two runs reports.
const { spawn } = require('node:child_process');
const fs = require('node:fs');

const bin = 'node_modules/jest/bin/jest.js';
const jest = spawn(process.execPath, [bin, '--watchAll', 'sum'], {
  stdio: ['pipe', 'ignore', 'pipe'],
});
let text = '';
let runs = 0;
jest.stderr.setEncoding('utf8').on('data', (chunk) => {
  text += chunk;
  const done = text.split('Ran all test suites').length - 1;
  if (done === runs) return;
  runs = done;
  if (runs === 1) fs.writeFileSync('sum.js', 'module.exports = (a, b) => a - b;\n');
  else jest.kill();
});
jest.on('exit', () => console.log(text.match(/^Tests: .*$/gm)?.join('\n') ?? text));
