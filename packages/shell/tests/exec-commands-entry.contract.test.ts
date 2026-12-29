import * as part from '@riftydev/shell/internal/exec-commands';
import { expect, it } from 'vitest';

it("exec's part gives a composition its executor alone, no class of its own graph's", () => {
  // `Replaced` is told by `instanceof`; the entry is built apart from the root's graph (ADR-0622
  // 2026-12-28), so one exported here would be another class than `runShFile` returns.
  expect(Object.keys(part)).toEqual(['createExecChildCommands']);
});
