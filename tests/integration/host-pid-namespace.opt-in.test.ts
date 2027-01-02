/**
 * B47, the honest path: the host has a real small pid, in a pid namespace of its own (pid 1 `sh`,
 * 2–8 fillers, the host 9), and the guest's own launches reach it. Opt-in: needs unprivileged
 * namespaces (`unshare -rpm`), which the CI runner is not known to allow; the gate holds
 * host-pid-collision.test.ts, the same host with its `process.pid` reading supplied.
 *
 *     RIFTY_PID_NAMESPACE=1 pnpm vitest run --project integration host-pid-namespace.opt-in
 *
 * `--kill-child`: the namespace, fillers included, ends with its `sh`.
 */
import { describe, expect, it } from 'vitest';
import { HOST, expectLivingTree, runHost } from './fixtures/host-pid/run.ts';

describe.skipIf(process.env.RIFTY_PID_NAMESPACE !== '1')(
  'integration (opt-in) — a bare Node host with a small real pid',
  () => {
    it('the guest launches past the host number: the host and its other children live on', () => {
      const line = `for i in 1 2 3 4 5 6 7; do sleep 60 & done; "${process.execPath}" --import tsx ${HOST} 6 2`;
      const run = runHost('unshare', [
        '-rpm',
        '--fork',
        '--kill-child',
        '--mount-proc',
        'sh',
        '-c',
        line,
      ]);
      expect(run.stderr).toBe('');
      expect(run.lines[0]).toBe('host 9');
      expect(expectLivingTree(run.lines)).toEqual({
        shells: [5, 7, 10, 12, 14, 16],
        servers: [6, 8, 11, 13, 15, 17],
      });
      expect(run.status).toBe(0);
    }, 60_000);
  },
);
