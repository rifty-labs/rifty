import { describe, expect, it } from 'vitest';
import { findMaybeSyncViolations, scanMaybeSync } from './maybe-sync.mjs';

const FILE = 'packages/workbench/src/workers/example.ts';
const IMPORT = "import { type MaybeSync, chain, later } from './maybe-sync.ts';\n";

function rules(source: string): string[] {
  return findMaybeSyncViolations(IMPORT + source, FILE).map(
    (violation: { rule: string; line: number }) => `${violation.rule}@${violation.line - 1}`,
  );
}

describe('maybe-sync class gate (ADR-0667)', () => {
  it('names every declaration that returns MaybeSync *Now', () => {
    expect(
      rules(`
        function apply(): MaybeSync<void> {}
        const record = (): MaybeSync<void> => undefined;
        interface Port { publish(): MaybeSync<void>; readonly mutate: () => MaybeSync<void>; }
        class Queue { #drain(): MaybeSync<void> {} drainNow(): MaybeSync<void> {} }
        const fine = (): MaybeSync<void> => undefined;
      `),
    ).toEqual(['name@2', 'name@3', 'name@4', 'name@4', 'name@5', 'name@6']);
  });

  it('refuses a raw result that is awaited, chained, bound, discarded or passed on', () => {
    expect(
      rules(`
        async function caller(port: { writeNow(): MaybeSync<void> }) {
          await port.writeNow();
          port.writeNow().then(() => {});
          const raw = port.writeNow();
          port.writeNow();
          Promise.all([port.writeNow()]);
          chain(() => 1, () => 2);
        }
      `),
    ).toEqual(['use@3', 'use@4', 'use@5', 'use@6', 'use@7', 'use@8']);
  });

  it('admits a raw result that is returned or is a thunk body a helper handles', () => {
    expect(
      rules(`
        function forward(port: { writeNow(): MaybeSync<void> }, ready: boolean) {
          later(() => port.writeNow());
          void later(() => chain(() => port.writeNow(), () => undefined));
          if (ready) return port.writeNow();
          return ready ? port.writeNow() : (chain(() => 1, () => 2) as MaybeSync<number>);
        }
        const viaArrow = (port: { writeNow(): MaybeSync<void> }) => port.writeNow();
      `),
    ).toEqual([]);
  });

  it('refuses a raw result returned from inside a try: its throw and its rejection part ways', () => {
    expect(
      rules(`
        function guarded(port: { writeNow(): MaybeSync<void> }) {
          try {
            return port.writeNow();
          } catch {
            return undefined;
          }
        }
        function cleaned(port: { writeNow(): MaybeSync<void> }) {
          try {
            return port.writeNow();
          } finally {
            port.toString();
          }
        }
        function handled(port: { writeNow(): MaybeSync<void> }) {
          try {
            port.toString();
          } catch {
            return port.writeNow();
          }
        }
      `),
    ).toEqual(['use@4', 'use@11']);
  });

  it('refuses a raw result returned from a catch its finally outlives, or through a parenthesized callee', () => {
    expect(
      rules(`
        function cleanedCatch(port: { writeNow(): MaybeSync<void> }) {
          try {
            port.toString();
          } catch {
            return port.writeNow();
          } finally {
            port.toString();
          }
        }
        async function wrapped(port: { writeNow(): MaybeSync<void> }) {
          await (port.writeNow)();
          (chain)(() => 1, () => 2);
          return (port.writeNow)();
        }
      `),
    ).toEqual(['use@6', 'use@12', 'use@13']);
  });

  it('follows a *Now function value only into *Now names and helpers', () => {
    expect(
      rules(`
        function pass(port: { writeNow(): MaybeSync<void> }, gate: Promise<void>, run: (f: () => unknown) => void) {
          const alias = port.writeNow;
          const writeNow = port.writeNow;
          const ports = { writeNow: port.writeNow, other: port.writeNow };
          gate.then(writeNow);
          later(writeNow);
          run(writeNow);
          if (writeNow && port.writeNow !== undefined) return;
        }
      `),
    ).toEqual(['reference@3', 'reference@5', 'reference@8']);
  });

  it('treats a renamed import of a raw helper as the helper', () => {
    expect(
      findMaybeSyncViolations(
        "import { chain as then2 } from './maybe-sync.ts';\nthen2(() => 1, () => 2);\n",
        FILE,
      ).map((violation: { rule: string }) => violation.rule),
    ).toEqual(['use']);
  });

  it('passes on this tree', () => {
    expect(scanMaybeSync()).toEqual([]);
  });
});
