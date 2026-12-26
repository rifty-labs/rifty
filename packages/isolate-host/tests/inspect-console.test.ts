/** What the guest's bundle can break of a printed value: a class name, an accessor of a missing part. */
import { expect, it } from 'vitest';
import { runCode } from '../src/index.ts';
import { nodeEval } from './support.ts';

it('isolate: a console and an object that holds one print as in Node', async () => {
  const code = `
    const { inspect } = require('util');
    const { Console } = console;
    const made = new Console({ write() {} });
    console.log(inspect({ logger: console, made }, { depth: 0 }), inspect(made).split('\\n')[0]);
    console.log(made instanceof Console, console instanceof Console, Console.name, String(console));
    new console.Console(process.stdout).log(Console === require('node:console').Console);
    class Logger extends Console { log(...a) { super.log('[shop]', ...a); } }
    new Logger(process.stdout).group('a logger of its own');
    console.log((async () => {}).bind(null), new URL('http://a/?q#h'), new URLSearchParams('a=1').keys());
    console.log(inspect(new URL('http://u:p@a:81/?q#h'), { showHidden: true }));`;
  const guest = await runCode(code);
  expect(guest).toMatchObject({ exitCode: 0, stdout: (await nodeEval(code)).stdout, stderr: '' });
});

it('isolate: `performance` prints, its missing `nodeTiming` as an accessor', async () => {
  const guest = await runCode("console.log({ performance }); console.log('after');");
  expect(guest).toMatchObject({ exitCode: 0, stderr: '' });
  expect(guest.stdout).toMatch(
    /^\{\n? *performance: Performance \{ nodeTiming: \[Getter\], timeOrigin: [\d.]+ \}\n?.*\}\nafter\n$/su,
  );
});
