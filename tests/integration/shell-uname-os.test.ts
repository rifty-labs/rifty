import { expect, it } from 'vitest';
import * as os from '../../packages/runtime-js/src/builtins/os.ts';
import { Shell } from '../../packages/shell/src/index.ts';

it('`uname` and `os` name one machine, as uname(2) does for both', async () => {
  const { stdout } = await new Shell().run('uname -a');
  const { type, hostname, release, version, machine } = os;
  expect(stdout).toBe(
    `${type()} ${hostname()} ${release()} ${version()} ${machine()} ${machine()} ${machine()} GNU/Linux\n`,
  );
});
