import type { ParityCase } from '../../src/types.ts';
import configLoader from './quickjs-config-loader.case.ts';
import contextArgErrors from './quickjs-context-arg-errors.case.ts';
import contextCycles from './quickjs-context-cycles.case.ts';
import directEval from './quickjs-direct-eval.case.ts';
import fnNameLength from './quickjs-fn-name-length.case.ts';
import returns from './quickjs-returns.case.ts';
import sandboxIsolation from './quickjs-sandbox-isolation.case.ts';
import sharedMutation from './quickjs-shared-mutation.case.ts';
import sharedStateRuns from './quickjs-shared-state-runs.case.ts';
import structuredResult from './quickjs-structured-result.case.ts';
import symbols from './quickjs-symbols.case.ts';
import templateClosure from './quickjs-template-closure.case.ts';
import throwWriteback from './quickjs-throw-writeback.case.ts';

/** The cases of QuickJS's membrane that pass on the default engine too, here on QuickJS (ADR-0674). */
const cases = [
  configLoader,
  contextArgErrors,
  contextCycles,
  directEval,
  fnNameLength,
  returns,
  sandboxIsolation,
  sharedMutation,
  sharedStateRuns,
  structuredResult,
  symbols,
  templateClosure,
  throwWriteback,
];

export default {
  code: [
    "globalThis.__RIFTY_VM_ENGINE = 'quickjs';",
    ...cases.map(({ code }) => `(() => {\n${code}\n})();`),
  ].join('\n'),
} satisfies ParityCase;
