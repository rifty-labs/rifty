import { Shell } from '@riftydev/shell';
import { describe, expect, it } from 'vitest';
import { createOwnerProcessListCommand } from './owner-process-list-command.ts';

describe('owner process-list command', () => {
  it('renders the live owner-root PID/PPID snapshot', async () => {
    const shell = new Shell();
    shell.registerCommand(
      'ps',
      createOwnerProcessListCommand(() => [
        { pid: 1, ppid: 0, command: 'rifty' },
        { pid: 2, ppid: 1, command: 'nodemon' },
        { pid: 20, ppid: 2, command: 'node' },
      ]),
    );

    const result = await shell.run('ps -A -o ppid,pid');

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(
      [' PPID   PID', '    0     1', '    1     2', '    2    20', ''].join('\n'),
    );
  });

  // tree-kill 1.2.2 asks so; a pid without children is its "done".
  it('names the children of one process, status 1 without any', async () => {
    const shell = new Shell();
    const rows = [
      { pid: 1, ppid: 0, command: 'rifty' },
      { pid: 2, ppid: 1, command: 'sh' },
      { pid: 20, ppid: 2, command: 'node' },
      { pid: 21, ppid: 2, command: 'node' },
    ];
    shell.registerCommand(
      'ps',
      createOwnerProcessListCommand(() => rows),
    );
    const run = async (line: string) => {
      const { exitCode, stdout, stderr } = await shell.run(line);
      return [exitCode, stdout, stderr];
    };
    expect(await run('ps -o pid --no-headers --ppid 2')).toEqual([0, '   20\n   21\n', '']);
    expect(await run('ps -o pid --no-headers --ppid 20')).toEqual([1, '', '']);
    expect(await run('ps --ppid 20 -o pid')).toEqual([1, '  PID\n', '']);
    for (const form of [
      '-o pid',
      '-A --ppid 2 -o pid',
      '--ppid 2',
      '-A -o pid,comm',
      '--ppid x -o pid',
    ])
      expect(await run(`ps ${form}`), form).toEqual([
        1,
        '',
        `ps: Not implemented: workbench.ps (unsupported ps form: ps ${form})\n`,
      ]);
  });

  it('fails loudly for an unsupported ps form', async () => {
    const shell = new Shell();
    shell.registerCommand(
      'ps',
      createOwnerProcessListCommand(() => []),
    );

    const result = await shell.run('ps aux');

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('ps: Not implemented: workbench.ps (unsupported ps form: ps aux)\n');
  });
});
