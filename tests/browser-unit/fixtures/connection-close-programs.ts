import type { NodeFileProgram } from './node-file-programs.ts';

/**
 * A program that ends in the first of the immediates its connection's end hurried (#1735): the second
 * has its task by then and never runs. Without COI the next program of the list is in the same realm.
 */
const ending = (how: string, end: string): NodeFileProgram => ({
  name: `http-connection-close-then-${how}`,
  files: {
    'main.js': `const http = require('node:http');
process.on('exit', (code) => {
  setImmediate(() => console.log('LATE after exit'));
  console.log('exit ' + code);
});
const server = http.createServer((req, res) => res.end('ok'));
server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  http.get({ port, host: '127.0.0.1', agent: false }, (res) => {
    res.resume().on('end', () => {
      setTimeout(() => console.log('LATE timer'), 1);
      setImmediate(() => {
        console.log('immediate');
        ${end}
      });
      setImmediate(() => console.log('LATE immediate'));
      for (const until = performance.now() + 5; performance.now() < until; );
    });
  });
});
`,
  },
  argv: ['main.js'],
});

export const connectionCloseThenEndPrograms: readonly NodeFileProgram[] = [
  ending('exit', 'process.exit(3);'),
  ending('throw', "throw new Error('mine');"),
];
