import { globalProcessManager, publishKernelSyncApi } from '@riftydev/kernel';
import { expect, it } from 'vitest';
import './index.ts';
import { waitingCommand } from './child_process-commands.ts';

/** The root ledger refuses the process, as `childRefused` does. */
function refusing(code: string | undefined): void {
  publishKernelSyncApi({
    call: () => {
      throw Object.assign(new Error('process.reserve: refused'), code && { code });
    },
    callBinary: () => new Uint8Array(),
  });
}
const start = () => waitingCommand('git commit', 7, () => {}, { cwd: '/', federated: true });

// A Worker's sh, killed: the word of it is on its way while git comes to its hook.
it('a command whose shell a signal ended is no process, and says nothing of it', () => {
  refusing('ESRCH');
  expect(start()).toBeUndefined();
  expect(globalProcessManager.list()).toEqual([]);
});

it('another refusal is told', () => {
  refusing(undefined);
  expect(start).toThrow('refused');
});
