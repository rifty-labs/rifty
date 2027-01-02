// B47: rifty straight in a Node process. The process table hands out no number its processes have
// as their parent: the host's OS pid, the parent of the host's children, is skipped. The host runs as
// a process of its own: its death is the observable (main: exit 1, `RangeError` on stderr). On the real
// pid: host-pid-real.test.ts; a real small one, in a pid namespace: host-pid-namespace.opt-in.test.ts.
import { describe, expect, it } from 'vitest';
import { HOST, OS_PID, PUBLIC_HOST, expectLivingTree, runHost } from './fixtures/host-pid/run.ts';

describe("a Node host: the process table skips the host's OS pid", () => {
  it('the guest launches past the host number: the host and its other children live on', () => {
    // siblings 2, 3; the guest 4; launch n: `sh`, then its server. 9: the host's reading.
    const run = runHost(process.execPath, ['--import', OS_PID, '--import', 'tsx', HOST, '6', '2'], {
      RIFTY_OS_PID: '9',
    });
    expect(run.stderr).toBe('');
    expect(run.lines[0]).toBe('host 9');
    expect(expectLivingTree(run.lines)).toEqual({
      shells: [5, 7, 10, 12, 14, 16],
      servers: [6, 8, 11, 13, 15, 17],
    });
    expect(run.status).toBe(0);
  }, 60_000);

  it('the real host pid: numbers and parents as on main', () => {
    const run = runHost(process.execPath, ['--import', 'tsx', HOST, '2', '2']);
    expect(run.stderr).toBe('');
    expect(run.lines[0]).toMatch(/^host \d+$/);
    expect(expectLivingTree(run.lines)).toEqual({ shells: [5, 7], servers: [6, 8] });
    expect(run.status).toBe(0);
  }, 60_000);

  // The long guest 2, short ones one at a time after it; 5: the host's reading.
  it.each([
    ['without', 'bare', [3, 4, 6, 7, 8], 5],
    ['with', 'shim', [3, 4, 5, 6, 7], 1],
  ])(
    'public export %s installNodeProcessShim: short guests past the host number, the long one lives on',
    (_, mode, shorts, ppid) => {
      const run = runHost(
        process.execPath,
        ['--import', OS_PID, '--import', 'tsx', PUBLIC_HOST, mode as string, '5'],
        { RIFTY_OS_PID: '5' },
      );
      expect(run.stderr).toBe('');
      expect(run.lines).toEqual([
        'host 5',
        ...(shorts as number[]).map((pid) => `short ${pid} exit 0 null: ${pid} ppid ${ppid}`),
        'long 2 exit 7 null',
        'host exits',
      ]);
      expect(run.status).toBe(0);
    },
    60_000,
  );
});
