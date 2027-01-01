import { expect, it } from 'vitest';
import { installNotKeptReason } from './npm-install-report.ts';

const failure = (path: string, message: string) => ({ path, op: 'write' as const, message });
/** `whole`: the one at `/` answers for every path, as the store says it. */
const reason = (failures: ReturnType<typeof failure>[], whole = true) =>
  installNotKeptReason(
    {
      status: 'refused',
      reason: 'guarded-scope-not-durable',
      report: {
        failures,
        total: failures.length,
        anyFailure: (asked) => failures.some((one) => asked(one.path, one)) || whole,
      },
    },
    '/app',
  );

it('names the failure of the installed tree, or one at `/`, which answers for every path', () => {
  const lost = failure('/', 'lost changes');
  expect(reason([failure('/other', 'x'), lost])).toContain('(first: write /: lost changes)');
  const own = failure('/app/node_modules/a', 'no room');
  expect(reason([lost, own])).toContain('(first: write /app/node_modules/a: no room)');
  // The root's own mode or times: nothing else is lost with them.
  expect(reason([failure('/', 'refused')], false)).not.toContain('first:');
});
